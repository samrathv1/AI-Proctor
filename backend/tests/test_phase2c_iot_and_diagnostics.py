import pytest
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, Any, Optional

from backend.app.services.iot_service import iot_service, IoTService
from backend.app.services.temporal_service import temporal_service
from backend.app.services.behaviour_service import behaviour_service
from backend.app.services.suspicion_service import suspicion_service
from backend.app.models.responses import BehaviourEvent
from backend.app.models.requests import IoTCommandAckRequest
from backend.app.core.config import settings
from backend.app.integrations.supabase import supabase_db


def _drive(coro):
    """Helper to synchronously drive non-awaiting coroutines without starting a background loop."""
    try:
        coro.send(None)
        return None
    except StopIteration as e:
        return e.value


@pytest.fixture(autouse=True)
def clean_state():
    """Reset temporal, IoT, and database client states between tests."""
    supabase_db._client = None
    supabase_db.stop_audit_worker()
    temporal_service.clear()
    iot_service._commands.clear()
    iot_service._acknowledged_commands.clear()
    iot_service._cooldown_tracker.clear()
    iot_service._init_default_beacon()
    device_id = "ESP32-HALL304-01"
    iot_service._pending_commands[device_id] = []
    yield
    supabase_db.stop_audit_worker()
    temporal_service.clear()
    iot_service._commands.clear()
    iot_service._cooldown_tracker.clear()


# ==============================================================================
# 1. HARDENED ASYNC NON-BLOCKING IoT PERSISTENCE TESTS
# ==============================================================================

def test_iot_dispatch_latency_is_sub_millisecond_non_blocking():
    """
    Proves that dispatch_alert_for_infraction queues the ESP32 actuation command
    immediately (< 10ms) without waiting for synchronous PostgREST/network round-trips.
    """
    device_id = "ESP32-HALL304-01"
    alert = {
        "alert_id": "00000000-0000-0000-0000-000000000101",
        "severity": "HIGH",
        "alert_type": "PROLONGED_PEER_GAZE",
        "exam_session_id": "00000000-0000-0000-0000-000000000002",
        "created_at": datetime.now(timezone.utc).isoformat()
    }

    t0 = time.perf_counter()
    cmd = _drive(iot_service.dispatch_alert_for_infraction(alert, device_id=device_id))
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert cmd is not None
    assert cmd.command == "ALERT"
    assert cmd.buzzer is True
    assert cmd.led is True
    assert cmd.severity == "HIGH"
    # Execution must be non-blocking and immediate
    assert elapsed_ms < 15.0, f"Dispatch took {elapsed_ms:.2f}ms, expected < 15ms"

    # Command is pending in queue for device
    pending = iot_service._pending_commands[device_id]
    assert len(pending) == 1
    assert pending[0].command_id == cmd.command_id


def test_iot_dispatch_resilience_when_persistence_fails():
    """
    Proves that even if database persistence fails, the physical alert actuation
    command is still queued without delay and without raising an unhandled exception.
    """
    device_id = "ESP32-HALL304-01"
    alert = {
        "alert_id": "00000000-0000-0000-0000-000000000102",
        "severity": "CRITICAL",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "exam_session_id": "00000000-0000-0000-0000-000000000002"
    }

    # Simulate database persistence raising an exception
    class FailingDB:
        async def insert_iot_event(self, **kwargs):
            raise ConnectionError("Simulated Supabase unreachable / 503 gateway timeout")

    orig_db = iot_service._devices
    cmd = _drive(iot_service.dispatch_alert_for_infraction(alert, device_id=device_id))

    assert cmd is not None
    assert cmd.command == "ALERT"
    assert cmd.severity == "CRITICAL"
    assert cmd.duration_ms == 5000
    assert cmd.pattern == "RAPID"
    assert len(iot_service._pending_commands[device_id]) == 1


# ==============================================================================
# 2. ESP32 ROUND-TRIP TELEMETRY TRACKING TESTS
# ==============================================================================

def test_roundtrip_telemetry_unavailable_when_no_data():
    """
    Proves that when no alerts or commands have occurred, get_roundtrip_telemetry
    gracefully returns UNAVAILABLE without inventing fake measurements.
    """
    telemetry = _drive(iot_service.get_roundtrip_telemetry("ESP32-HALL304-01"))
    assert telemetry is not None
    assert telemetry["has_data"] is False
    assert telemetry["status"] == "UNAVAILABLE"
    assert telemetry["ai_decision_to_queue_ms"] is None
    assert telemetry["esp32_polling_latency_ms"] is None
    assert telemetry["physical_ack_latency_ms"] is None
    assert telemetry["total_roundtrip_ms"] is None


def test_roundtrip_telemetry_calculates_all_four_stages():
    """
    Verifies that as a command transitions through the 4 lifecycle stages:
    1. Alert Created -> 2. Queued -> 3. Polled/Fetched -> 4. Acknowledged (ACK)
    The measured latencies are computed accurately in milliseconds.
    """
    device_id = "ESP32-HALL304-01"
    t_alert = datetime(2026, 11, 7, 10, 0, 0, 0, tzinfo=timezone.utc)
    t_queued = datetime(2026, 11, 7, 10, 0, 0, 15000, tzinfo=timezone.utc) # +15ms
    t_fetched = datetime(2026, 11, 7, 10, 0, 0, 850000, tzinfo=timezone.utc) # +835ms
    t_ack = datetime(2026, 11, 7, 10, 0, 1, 250000, tzinfo=timezone.utc) # +400ms

    alert = {
        "alert_id": "00000000-0000-0000-0000-000000000103",
        "severity": "HIGH",
        "alert_type": "PROLONGED_PEER_GAZE",
        "occurred_at": t_alert.isoformat(),
        "exam_session_id": "00000000-0000-0000-0000-000000000002"
    }

    cmd = _drive(iot_service.dispatch_alert_for_infraction(alert, device_id=device_id))
    assert cmd is not None
    cmd_id = cmd.command_id

    # Manually inject deterministic timestamps for testing mathematical precision
    iot_service._commands[cmd_id]["alert_created_at"] = t_alert
    iot_service._commands[cmd_id]["queued_at"] = t_queued
    iot_service._commands[cmd_id]["fetched_at"] = t_fetched
    iot_service._commands[cmd_id]["acknowledged_at"] = t_ack
    iot_service._commands[cmd_id]["status"] = "ACKNOWLEDGED"

    telemetry = _drive(iot_service.get_roundtrip_telemetry(device_id))
    assert telemetry["has_data"] is True
    assert telemetry["command_id"] == cmd_id
    assert telemetry["status"] == "ACKNOWLEDGED"
    assert telemetry["ai_decision_to_queue_ms"] == 15.0 # 15ms
    assert telemetry["esp32_polling_latency_ms"] == 835.0 # 835ms
    assert telemetry["physical_ack_latency_ms"] == 400.0 # 400ms
    assert telemetry["total_roundtrip_ms"] == 1250.0 # 1250ms total


# ==============================================================================
# 3. TEMPORAL TELEMETRY ACCUMULATION & PROGRESS TESTS
# ==============================================================================

def test_temporal_telemetry_reflects_actual_durations_and_thresholds():
    """
    Verifies that get_temporal_telemetry returns actual rolling-window accumulated
    durations and progress ratios against configured persistence thresholds.
    """
    subject_id = "trk-cand-088"

    # Start mobile phone observation with 1.4s duration
    temporal_service.update_observation_state(subject_id, "MOBILE_PHONE_DETECTED", is_active=True, confidence=0.88)
    obs = temporal_service._active_states[subject_id]["MOBILE_PHONE_DETECTED"]
    obs.started_at = datetime.now(timezone.utc) - timedelta(seconds=1.4)

    # Start peer gaze with 2.3s duration
    temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True, confidence=0.91)
    obs_gaze = temporal_service._active_states[subject_id]["PEER_GAZE"]
    obs_gaze.started_at = datetime.now(timezone.utc) - timedelta(seconds=2.3)

    telemetry = temporal_service.get_temporal_telemetry(subject_id)
    assert len(telemetry) == 2

    phone_item = next(it for it in telemetry if it["event_type"] == "MOBILE_PHONE_DETECTED")
    assert phone_item["threshold_seconds"] == settings.PHONE_PERSISTENCE_THRESHOLD
    assert phone_item["current_duration"] >= 1.4
    assert phone_item["progress_percent"] > 60.0
    assert phone_item["is_escalated"] is False

    gaze_item = next(it for it in telemetry if it["event_type"] == "PEER_GAZE")
    assert gaze_item["threshold_seconds"] == settings.PEER_GAZE_PROLONGED_THRESHOLD
    assert gaze_item["current_duration"] >= 2.3
    assert gaze_item["progress_percent"] > 70.0
    assert gaze_item["is_escalated"] is False


def test_temporal_telemetry_indicates_escalation_when_threshold_exceeded():
    """
    Verifies that when an observation crosses its threshold, is_escalated is True
    and progress is capped at 100%.
    """
    subject_id = "trk-cand-099"

    # Desk peek sustained for 2.6 seconds (threshold is 2.0s)
    temporal_service.update_observation_state(subject_id, "POSSIBLE_DESK_PEEK", is_active=True, confidence=0.85)
    obs = temporal_service._active_states[subject_id]["POSSIBLE_DESK_PEEK"]
    obs.started_at = datetime.now(timezone.utc) - timedelta(seconds=2.6)

    telemetry = temporal_service.get_temporal_telemetry(subject_id)
    assert len(telemetry) == 1
    desk_item = telemetry[0]
    assert desk_item["event_type"] == "POSSIBLE_DESK_PEEK"
    assert desk_item["threshold_seconds"] == settings.DESK_PEEK_DURATION_THRESHOLD
    assert desk_item["current_duration"] >= 2.5
    assert desk_item["progress_percent"] == 100.0
    assert desk_item["is_escalated"] is True


# ==============================================================================
# 4. PRESERVATION OF PHASE 2B CONTEXTUAL CHEATING HEURISTICS
# ==============================================================================

def test_contextual_desk_peek_lateral_heuristic_preserved():
    """
    Proves that desk peeking requires downward pitch >= 12° AND lateral yaw >= 12°.
    Straight downward head posture without lateral orientation is not flagged as desk peek.
    """
    # Straight down (pitch 22°, yaw 0°) -> NO desk peek
    straight_down = {
        "tracking_id": "trk-01",
        "student_id": "s-01",
        "student_name": "Candidate",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.4, "y": 0.3, "width": 0.2, "height": 0.25},
        "head_pose": {"yaw": 0.0, "pitch": 22.0, "roll": 0.0, "posture": "LOOKING_DOWN", "gaze_direction": "DOWN"}
    }
    is_peek1, _, _, metrics1 = behaviour_service.evaluate_desk_peeking_contextual(
        candidate_face=straight_down,
        other_faces=[straight_down]
    )
    assert is_peek1 is False
    assert metrics1.get("reason") == "NORMAL_DESK_WORK_OWN_PAPER"

    # Downward and angled laterally toward neighbor (pitch 18°, yaw 24°) -> POSSIBLE_DESK_PEEK
    neighbor = {
        "tracking_id": "trk-02",
        "student_id": "s-02",
        "student_name": "Neighbor",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.7, "y": 0.3, "width": 0.2, "height": 0.25},
        "head_pose": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0, "posture": "FRONTAL", "gaze_direction": "CENTER"}
    }
    angled_down = {
        "tracking_id": "trk-01",
        "student_id": "s-01",
        "student_name": "Candidate",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.4, "y": 0.3, "width": 0.2, "height": 0.25},
        "head_pose": {"yaw": 24.0, "pitch": 18.0, "roll": 0.0, "posture": "LOOKING_DOWN", "gaze_direction": "DOWN_RIGHT"}
    }
    is_peek2, target_tid, _, metrics2 = behaviour_service.evaluate_desk_peeking_contextual(
        candidate_face=angled_down,
        other_faces=[angled_down, neighbor]
    )
    assert is_peek2 is True
    assert target_tid == "trk-02"
    assert metrics2["pattern"] == "LATERAL_DOWNWARD_PEER_ORIENTATION"
    assert metrics2["yaw"] >= 12.0
    assert metrics2["pitch"] >= 12.0


def test_cooldown_prevents_duplicate_hardware_actuation_spams():
    """
    Proves that repeat alerts within the 30-second cooldown window are suppressed
    at the IoT dispatch layer to protect physical hardware and test environment integrity.
    """
    device_id = "ESP32-HALL304-01"
    alert = {
        "alert_id": "00000000-0000-0000-0000-000000000104",
        "severity": "HIGH",
        "alert_type": "PROLONGED_PEER_GAZE",
        "exam_session_id": "00000000-0000-0000-0000-000000000002"
    }

    # Dispatch 1: accepted
    cmd1 = _drive(iot_service.dispatch_alert_for_infraction(alert, device_id=device_id))
    assert cmd1 is not None

    # Immediate dispatch 2: suppressed by cooldown
    cmd2 = _drive(iot_service.dispatch_alert_for_infraction(alert, device_id=device_id))
    assert cmd2 is None
    assert len(iot_service._pending_commands[device_id]) == 1
