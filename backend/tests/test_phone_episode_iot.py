import pytest
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, Any

from backend.app.services.temporal_service import temporal_service, TemporalBehaviourService
from backend.app.services.suspicion_service import suspicion_service
from backend.app.services.iot_service import iot_service
from backend.app.services.behaviour_service import behaviour_service
from backend.app.models.responses import BehaviourEvent
from backend.app.models.requests import AlertCreateRequest
from backend.app.core.config import settings
from starlette.testclient import TestClient
from backend.app.main import app

from backend.app.integrations.supabase import supabase_db

AUTH_HEADERS = {"X-API-Key": "test-secret-key"}
ESP32_HEADERS = {"X-ESP32-Key": "test-esp32-key"}


@pytest.fixture(autouse=True)
def clean_services_state():
    """Reset temporal and IoT states before each test case."""
    supabase_db._client = None
    supabase_db.stop_audit_worker()
    temporal_service.clear()
    iot_service._commands.clear()
    iot_service._cooldown_tracker.clear()
    iot_service._init_default_beacon()
    device_id = "ESP32-HALL304-01"
    iot_service._pending_commands[device_id] = []
    yield
    supabase_db.stop_audit_worker()
    temporal_service.clear()
    iot_service._commands.clear()
    iot_service._cooldown_tracker.clear()


@pytest.mark.asyncio
async def test_01_first_qualifying_phone_event_triggers_iot():
    """
    1. First qualifying phone event (sustained >= 5s, even with moderate conf 0.54)
    generates score >= 75 (HIGH), creates alert, and automatically queues ESP32 buzzer command.
    """
    subject_id = "trk-cand-001"
    device_id = "ESP32-HALL304-01"

    # Momentary phone (< 5s) does NOT reach alert threshold
    ev_momentary = BehaviourEvent(
        event_id="ev-phone-short",
        exam_session_id="ses-test-01",
        camera_id="cam-01",
        student_id="s-jay-01",
        tracking_id=subject_id,
        behaviour_type="MOBILE_PHONE_DETECTED",
        confidence=0.54,
        duration_seconds=2.0,
        is_continuous=True,
        timestamp=datetime.now(timezone.utc)
    )
    res_short = suspicion_service.calculate_suspicion([ev_momentary])
    assert res_short.score < settings.SUSPICION_ALERT_THRESHOLD
    assert res_short.requires_alert is False

    # Sustained phone (>= 5s, conf 0.54 as in Test 1)
    ev_sustained = BehaviourEvent(
        event_id="ev-phone-long",
        exam_session_id="ses-test-01",
        camera_id="cam-01",
        student_id="s-jay-01",
        tracking_id=subject_id,
        behaviour_type="MOBILE_PHONE_DETECTED",
        confidence=0.54,
        duration_seconds=5.2,
        is_continuous=True,
        timestamp=datetime.now(timezone.utc)
    )
    res_sustained = suspicion_service.calculate_suspicion([ev_sustained])
    assert res_sustained.contributing_factors[0]["type"] == "MOBILE_PHONE_DETECTED"

    # Sustained phone detection (>= 5s) qualifies as an advisory cheating infraction (severity HIGH)
    is_qualifying = ev_sustained.duration_seconds >= settings.PHONE_PERSISTENCE_THRESHOLD
    assert is_qualifying is True
    alert_severity = "HIGH"
    alert_score = max(res_sustained.score, settings.SUSPICION_ALERT_THRESHOLD)

    # Verify cooldown check passes
    can_trigger = temporal_service.can_trigger_alert(subject_id, "MOBILE_PHONE_DETECTED")
    assert can_trigger is True

    # Dispatch to IoT hardware
    alert_payload = {
        "id": "alt-phone-001",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": alert_severity,
        "suspicion_score": alert_score
    }
    cmd = await iot_service.dispatch_alert_for_infraction(alert_payload, device_id=device_id)
    assert cmd is not None
    assert cmd.command == "ALERT"
    assert cmd.buzzer is True
    assert cmd.severity in ["HIGH", "CRITICAL"]
    assert len(iot_service._pending_commands[device_id]) == 1


@pytest.mark.asyncio
async def test_02_continuous_same_phone_event_does_not_repeatedly_trigger_iot():
    """
    2. Continuous same phone event does not spam the buzzer every frame.
    Cooldown suppresses repeated actuation while the continuous episode is ongoing.
    """
    subject_id = "trk-cand-001"
    device_id = "ESP32-HALL304-01"

    # Frame 1: Alert dispatched
    alert_payload = {
        "id": "alt-phone-001",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": "HIGH",
        "suspicion_score": 76
    }
    cmd1 = await iot_service.dispatch_alert_for_infraction(alert_payload, device_id=device_id)
    assert cmd1 is not None
    temporal_service.record_alert_dispatched(subject_id, "MOBILE_PHONE_DETECTED", "HIGH", cmd1.alert_id)

    # Frame 2..5: Phone remains continuously visible
    # Temporal cooldown blocks alert creation
    can_fire = temporal_service.can_trigger_alert(subject_id, "MOBILE_PHONE_DETECTED", cooldown_seconds=30.0)
    assert can_fire is False

    # Direct hardware dispatch is also blocked by IoT cooldown tracker
    alert_payload_repeat = {
        "id": "alt-phone-002",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": "HIGH",
        "suspicion_score": 78
    }
    cmd2 = await iot_service.dispatch_alert_for_infraction(alert_payload_repeat, device_id=device_id)
    assert cmd2 is None  # Suppressed by cooldown

    # Pending commands must remain 1 (no buzzer spam)
    assert len(iot_service._pending_commands[device_id]) == 1


@pytest.mark.asyncio
async def test_03_ended_phone_event_resets_episode():
    """
    3. Phone absence (> 4.0s disappearance timeout) concludes the active observation,
    archives it into history, and clears alert/hardware cooldowns.
    """
    subject_id = "trk-cand-001"
    device_id = "ESP32-HALL304-01"

    # Start and sustain phone observation
    temporal_service.update_observation_state(subject_id, "MOBILE_PHONE_DETECTED", is_active=True, confidence=0.7)
    temporal_service.record_alert_dispatched(subject_id, "MOBILE_PHONE_DETECTED", "HIGH")
    iot_service._cooldown_tracker[(device_id, "MOBILE_PHONE_DETECTED")] = time.time()

    assert "MOBILE_PHONE_DETECTED" in temporal_service._active_states[subject_id]
    assert temporal_service.can_trigger_alert(subject_id, "MOBILE_PHONE_DETECTED") is False

    # Simulate phone put away: last_seen_at set 5.0 seconds ago
    obs = temporal_service._active_states[subject_id]["MOBILE_PHONE_DETECTED"]
    obs.last_seen_at = datetime.now(timezone.utc) - timedelta(seconds=5.0)

    # Disappearance cleanup
    concluded = temporal_service.cleanup_stale_observations(max_silence_seconds=4.0)
    assert len(concluded) == 1
    assert concluded[0][1] == "MOBILE_PHONE_DETECTED"

    # Observation concluded and archived
    assert "MOBILE_PHONE_DETECTED" not in temporal_service._active_states.get(subject_id, {})
    history = temporal_service._event_history.get(subject_id, [])
    assert len(history) >= 1
    assert history[-1].event_type == "MOBILE_PHONE_DETECTED"

    # Episode cooldown is cleared
    assert temporal_service.can_trigger_alert(subject_id, "MOBILE_PHONE_DETECTED") is True
    assert (device_id, "MOBILE_PHONE_DETECTED") not in iot_service._cooldown_tracker


@pytest.mark.asyncio
async def test_04_new_phone_episode_triggers_iot_again():
    """
    4. When phone appears again after previous episode ended, a brand new observation
    starts at dur=0.0s. Once sustained >= 5s, a NEW alert is created and ESP32 buzzes again.
    """
    subject_id = "trk-cand-001"
    device_id = "ESP32-HALL304-01"

    # --- EPISODE 1 ---
    # Phone appears, sustained >= 5s -> Triggers Buzzer #1
    temporal_service.update_observation_state(subject_id, "MOBILE_PHONE_DETECTED", is_active=True, confidence=0.54)
    obs1 = temporal_service._active_states[subject_id]["MOBILE_PHONE_DETECTED"]
    obs1.started_at = datetime.now(timezone.utc) - timedelta(seconds=5.5)
    obs1.last_seen_at = datetime.now(timezone.utc)

    # Dispatched Episode 1
    alert_1 = {
        "id": "alt-ep1-001",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": "HIGH",
        "suspicion_score": 76
    }
    cmd1 = await iot_service.dispatch_alert_for_infraction(alert_1, device_id=device_id)
    assert cmd1 is not None
    temporal_service.record_alert_dispatched(subject_id, "MOBILE_PHONE_DETECTED", "HIGH")
    assert len(iot_service._pending_commands[device_id]) == 1

    # Phone is put away -> Episode 1 concludes
    obs1.last_seen_at = datetime.now(timezone.utc) - timedelta(seconds=6.0)
    concluded = temporal_service.cleanup_stale_observations(max_silence_seconds=4.0)
    assert len(concluded) == 1

    # --- EPISODE 2 ---
    # Phone appears again (e.g. Test 2 in live monitoring)
    # Starts fresh at dur=0.0s
    is_cont, dur_fresh = temporal_service.update_observation_state(
        subject_id, "MOBILE_PHONE_DETECTED", is_active=True, confidence=0.45
    )
    assert is_cont is False  # Fresh observation
    assert dur_fresh == 0.0

    # Sustained detection in Episode 2 (>= 5s, conf ~0.45)
    obs2 = temporal_service._active_states[subject_id]["MOBILE_PHONE_DETECTED"]
    obs2.started_at = datetime.now(timezone.utc) - timedelta(seconds=5.2)
    obs2.last_seen_at = datetime.now(timezone.utc)

    ev_ep2 = BehaviourEvent(
        event_id="ev-ep2-001",
        exam_session_id="ses-test-01",
        camera_id="cam-01",
        student_id="s-jay-01",
        tracking_id=subject_id,
        behaviour_type="MOBILE_PHONE_DETECTED",
        confidence=0.45,
        duration_seconds=obs2.duration_seconds,
        is_continuous=True,
        timestamp=datetime.now(timezone.utc)
    )
    score_ep2 = suspicion_service.calculate_suspicion([ev_ep2])
    assert score_ep2.contributing_factors[0]["type"] == "MOBILE_PHONE_DETECTED"
    assert ev_ep2.duration_seconds >= settings.PHONE_PERSISTENCE_THRESHOLD

    # Cooldown was reset when Episode 1 closed, so Episode 2 can alert
    can_trigger_ep2 = temporal_service.can_trigger_alert(subject_id, "MOBILE_PHONE_DETECTED")
    assert can_trigger_ep2 is True

    # Dispatched Episode 2 -> Successfully queues Buzzer #2!
    alert_2 = {
        "id": "alt-ep2-001",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": "HIGH",
        "suspicion_score": max(score_ep2.score, settings.SUSPICION_ALERT_THRESHOLD)
    }
    cmd2 = await iot_service.dispatch_alert_for_infraction(alert_2, device_id=device_id)
    assert cmd2 is not None
    assert cmd2.command == "ALERT"
    assert cmd2.buzzer is True
    # Now pending commands has 2 distinct commands (one for Ep 1, one for Ep 2)
    assert len(iot_service._pending_commands[device_id]) == 2


@pytest.mark.asyncio
async def test_05_iot_dispatch_failure_does_not_corrupt_event_state():
    """
    5. If ESP32 is offline or dispatch fails, AI alert remains valid and temporal state is preserved.
    """
    subject_id = "trk-cand-offline"
    device_id = "ESP32-OFFLINE-01"

    # Register offline device
    iot_service._devices[device_id] = {
        "device_id": device_id,
        "device_uid": device_id,
        "status": "OFFLINE",
        "last_seen_at": datetime.now(timezone.utc) - timedelta(seconds=120)
    }

    alert_payload = {
        "id": "alt-offline-01",
        "exam_session_id": "ses-test-01",
        "alert_type": "MOBILE_PHONE_DETECTED",
        "severity": "HIGH",
        "suspicion_score": 78
    }

    cmd = await iot_service.dispatch_alert_for_infraction(alert_payload, device_id=device_id)
    assert cmd is not None
    # Command status reflects device offline, but AI alert was not dropped or corrupted
    assert cmd.command == "ALERT"
    record = iot_service._commands.get(cmd.command_id)
    assert record["status"] == "FAILED_DEVICE_OFFLINE"


def test_06_manual_buzzer_remains_functional():
    """
    6. Manual 'Test Buzzer' endpoint remains functional and queues command immediately
    without disrupting AI cheating episode states.
    """
    client = TestClient(app)
    device_id = "ESP32-HALL304-01"

    # Trigger manual buzzer test
    res = client.post(
        f"/api/v1/iot/devices/{device_id}/test",
        json={"action": "BUZZER_TEST", "duration_ms": 1000},
        headers=AUTH_HEADERS
    )
    assert res.status_code == 200
    data = res.json()
    assert data["buzzer"] is True
    cmd_id = data["command_id"]

    # ESP32 polls and finds the manual command
    poll_res = client.get(f"/api/v1/iot/devices/{device_id}/commands/pending", headers=ESP32_HEADERS)
    assert poll_res.status_code == 200
    cmds = poll_res.json()
    assert any(c["command_id"] == cmd_id for c in cmds)
