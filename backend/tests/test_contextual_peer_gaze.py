import pytest
import time
from datetime import datetime, timezone, timedelta
from typing import Dict, Any, List

from backend.app.services.head_pose_service import head_pose_service, HeadPoseResult
from backend.app.services.temporal_service import temporal_service
from backend.app.services.behaviour_service import behaviour_service
from backend.app.services.suspicion_service import suspicion_service
from backend.app.services.iot_service import iot_service
from backend.app.models.responses import BehaviourEvent
from backend.app.core.config import settings
from backend.app.integrations.supabase import supabase_db


@pytest.fixture(autouse=True)
def reset_services():
    """Ensure clean temporal and IoT state between tests."""
    temporal_service.clear()
    iot_service._cooldown_tracker.clear()
    supabase_db._client = None
    yield
    supabase_db.stop_audit_worker()
    temporal_service.clear()
    iot_service._cooldown_tracker.clear()


# ==============================================================================
# TEST 1: One candidate turns right. No second candidate.
# Expected: HEAD_TURN_RIGHT only. No PEER_GAZE.
# ==============================================================================
def test_candidate_turns_right_alone_no_peer_gaze():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "student_name": "Jay Gadhave",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.40, "y": 0.30, "width": 0.20, "height": 0.25},
        "head_pose": {
            "yaw": 28.0,
            "pitch": 2.0,
            "roll": 1.0,
            "posture": "HEAD_TURN_RIGHT",
            "gaze_direction": "RIGHT",
            "is_looking_away": True,
            "confidence": 0.92
        }
    }
    all_faces = [candidate_a]

    is_peer_gaze, target_tid, target_sid, metrics = behaviour_service.evaluate_peer_gaze(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_peer_gaze is False
    assert target_tid is None
    assert target_sid is None
    assert metrics.get("reason") == "NO_PEER_IN_VIEWING_CONE_OR_EXCEEDS_PROXIMITY"


# ==============================================================================
# TEST 2: Two candidates visible. Candidate A turns toward Candidate B.
# Expected: PEER_GAZE evidence.
# ==============================================================================
def test_two_candidates_a_turns_toward_b_peer_gaze():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "student_name": "Candidate A",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.15, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {
            "yaw": 24.0,
            "pitch": 0.0,
            "roll": 0.0,
            "posture": "HEAD_TURN_RIGHT",
            "gaze_direction": "RIGHT",
            "is_looking_away": True,
            "confidence": 0.90
        }
    }
    candidate_b = {
        "tracking_id": "trk-cand-02",
        "student_id": "std-002",
        "student_name": "Candidate B",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.60, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {
            "yaw": 0.0,
            "pitch": 0.0,
            "roll": 0.0,
            "posture": "FRONTAL",
            "gaze_direction": "CENTER",
            "is_looking_away": False,
            "confidence": 0.95
        }
    }
    all_faces = [candidate_a, candidate_b]

    is_peer_gaze, target_tid, target_sid, metrics = behaviour_service.evaluate_peer_gaze(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_peer_gaze is True
    assert target_tid == "trk-cand-02"
    assert target_sid == "std-002"
    assert metrics["angular_alignment"] is True
    assert metrics["proximity_satisfied"] is True
    assert metrics["viewing_direction"] == "RIGHT"
    assert metrics["relative_direction"] == "RIGHT"


# ==============================================================================
# TEST 3: Candidate A turns away from Candidate B.
# Expected: PEER_GAZE stops/resets.
# ==============================================================================
def test_candidate_a_turns_away_from_b_resets():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "bbox": {"x": 0.15, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {
            "yaw": -24.0,  # Looking LEFT (away from B who is on the right)
            "pitch": 0.0,
            "roll": 0.0,
            "posture": "HEAD_TURN_LEFT",
            "gaze_direction": "LEFT",
            "is_looking_away": True,
            "confidence": 0.90
        }
    }
    candidate_b = {
        "tracking_id": "trk-cand-02",
        "student_id": "std-002",
        "bbox": {"x": 0.60, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {"yaw": 0.0, "pitch": 0.0, "roll": 0.0, "posture": "FRONTAL"}
    }
    all_faces = [candidate_a, candidate_b]

    is_peer_gaze, target_tid, target_sid, metrics = behaviour_service.evaluate_peer_gaze(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_peer_gaze is False
    assert target_tid is None
    assert metrics.get("reason") == "NO_PEER_IN_VIEWING_CONE_OR_EXCEEDS_PROXIMITY"

    # Concluding active observation resets temporal state cleanly
    temporal_service.update_observation_state("trk-cand-01", "PEER_GAZE", is_active=True)
    is_cont, dur = temporal_service.update_observation_state("trk-cand-01", "PEER_GAZE", is_active=False)
    assert is_cont is False


# ==============================================================================
# TEST 4: Brief glance toward another candidate.
# Expected: No immediate HIGH/cheating confirmation.
# ==============================================================================
def test_brief_glance_toward_candidate_no_high_alert():
    now = datetime.now(timezone.utc)
    brief_event = BehaviourEvent(
        event_id="beh-glance-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id="trk-cand-01",
        student_id="std-001",
        behaviour_type="PEER_GAZE",
        confidence=0.85,
        timestamp=now,
        duration_seconds=0.6,
        is_continuous=False
    )
    head_turn_ev = BehaviourEvent(
        event_id="beh-turn-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id="trk-cand-01",
        student_id="std-001",
        behaviour_type="HEAD_TURN_RIGHT",
        confidence=0.88,
        timestamp=now,
        duration_seconds=0.6,
        is_continuous=False
    )

    result = suspicion_service.calculate_suspicion([brief_event, head_turn_ev])

    # Brief glance should be LOW severity, far below alert threshold (75)
    assert result.severity == "LOW"
    assert result.score < 40
    assert result.requires_alert is False
    assert result.recommended_action == "NONE"


# ==============================================================================
# TEST 5: Persistent gaze toward another candidate.
# Expected: PROLONGED_PEER_GAZE after configured temporal criteria.
# ==============================================================================
def test_persistent_gaze_escalates_to_prolonged_peer_gaze():
    subject_id = "trk-cand-01"

    # Start peer gaze observation
    temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True, confidence=0.90)

    # Simulate passing of 3.2 seconds
    obs = temporal_service._active_states[subject_id]["PEER_GAZE"]
    obs.started_at = datetime.now(timezone.utc) - timedelta(seconds=3.2)
    obs.last_seen_at = datetime.now(timezone.utc)

    is_cont, dur = temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True, confidence=0.90)
    assert is_cont is True
    assert dur >= settings.PEER_GAZE_PROLONGED_THRESHOLD  # >= 3.0s

    # Generate prolonged peer gaze event
    now = datetime.now(timezone.utc)
    prolonged_ev = BehaviourEvent(
        event_id="beh-prolonged-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id=subject_id,
        behaviour_type="PROLONGED_PEER_GAZE",
        confidence=0.92,
        timestamp=now,
        duration_seconds=dur,
        is_continuous=True
    )
    peer_ev = BehaviourEvent(
        event_id="beh-peer-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id=subject_id,
        behaviour_type="PEER_GAZE",
        confidence=0.92,
        timestamp=now,
        duration_seconds=dur,
        is_continuous=True
    )
    turn_ev = BehaviourEvent(
        event_id="beh-turn-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id=subject_id,
        behaviour_type="HEAD_TURN_RIGHT",
        confidence=0.92,
        timestamp=now,
        duration_seconds=dur,
        is_continuous=True
    )

    result = suspicion_service.calculate_suspicion([prolonged_ev, peer_ev, turn_ev])
    # Persistent peer gaze elevates suspicion score significantly higher than brief glance
    assert result.score >= 40
    assert any(factor["type"] == "PROLONGED_PEER_GAZE" for factor in result.contributing_factors)


# ==============================================================================
# TEST 6: Candidate looks down alone.
# Expected: LOOKING_DOWN only. No POSSIBLE_DESK_PEEK.
# ==============================================================================
def test_candidate_looks_down_alone_no_desk_peek():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "bbox": {"x": 0.40, "y": 0.35, "width": 0.20, "height": 0.25},
        "head_pose": {
            "pitch": 22.0,  # Looking down at own paper
            "yaw": 2.0,     # Frontal downward angle (< 12.0°)
            "roll": 0.0,
            "posture": "LOOKING_DOWN",
            "gaze_direction": "CENTER",
            "is_looking_away": True,
            "confidence": 0.92
        }
    }
    all_faces = [candidate_a]

    is_desk_peek, target_tid, target_sid, metrics = behaviour_service.evaluate_desk_peeking_contextual(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_desk_peek is False
    assert target_tid is None
    assert metrics.get("reason") == "NORMAL_DESK_WORK_OWN_PAPER"


# ==============================================================================
# TEST 7: Candidate looks down + sideways toward nearby candidate for configured persistence.
# Expected: POSSIBLE_DESK_PEEK.
# ==============================================================================
def test_candidate_looks_down_and_sideways_toward_peer():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "bbox": {"x": 0.20, "y": 0.35, "width": 0.18, "height": 0.22},
        "head_pose": {
            "pitch": 20.0,  # Looking down
            "yaw": 22.0,    # AND turned toward peer on the right
            "roll": 0.0,
            "posture": "LOOKING_DOWN",
            "gaze_direction": "RIGHT",
            "is_looking_away": True,
            "confidence": 0.90
        }
    }
    candidate_b = {
        "tracking_id": "trk-cand-02",
        "student_id": "std-002",
        "bbox": {"x": 0.65, "y": 0.35, "width": 0.18, "height": 0.22},
        "head_pose": {"pitch": 18.0, "yaw": 0.0, "roll": 0.0, "posture": "LOOKING_DOWN"}
    }
    all_faces = [candidate_a, candidate_b]

    is_desk_peek, target_tid, target_sid, metrics = behaviour_service.evaluate_desk_peeking_contextual(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_desk_peek is True
    assert target_tid == "trk-cand-02"
    assert target_sid == "std-002"
    assert metrics.get("pattern") == "LATERAL_DOWNWARD_PEER_ORIENTATION"

    # Test temporal persistence threshold (2.0s)
    subject_id = "trk-cand-01"
    temporal_service.update_observation_state(subject_id, "POSSIBLE_DESK_PEEK", is_active=True, confidence=0.90)

    # Short observation (< 2.0s) does not meet threshold
    obs = temporal_service._active_states[subject_id]["POSSIBLE_DESK_PEEK"]
    assert obs.duration_seconds < settings.DESK_PEEK_DURATION_THRESHOLD

    # Simulate 2.5s persistence
    obs.started_at = datetime.now(timezone.utc) - timedelta(seconds=2.5)
    is_cont, dur = temporal_service.update_observation_state(subject_id, "POSSIBLE_DESK_PEEK", is_active=True)
    assert dur >= settings.DESK_PEEK_DURATION_THRESHOLD


# ==============================================================================
# TEST 8: Multiple candidates. Verify each candidate is evaluated independently.
# ==============================================================================
def test_multiple_candidates_evaluated_independently():
    # A is looking at B; B is looking straight forward; C is looking at B
    candidate_a = {
        "tracking_id": "trk-A",
        "student_id": "std-A",
        "bbox": {"x": 0.10, "y": 0.30, "width": 0.15, "height": 0.20},
        "head_pose": {"yaw": 25.0, "pitch": 0.0, "posture": "HEAD_TURN_RIGHT", "gaze_direction": "RIGHT"}
    }
    candidate_b = {
        "tracking_id": "trk-B",
        "student_id": "std-B",
        "bbox": {"x": 0.50, "y": 0.30, "width": 0.15, "height": 0.20},
        "head_pose": {"yaw": 0.0, "pitch": 0.0, "posture": "FRONTAL", "gaze_direction": "CENTER"}
    }
    candidate_c = {
        "tracking_id": "trk-C",
        "student_id": "std-C",
        "bbox": {"x": 0.85, "y": 0.30, "width": 0.15, "height": 0.20},
        "head_pose": {"yaw": -25.0, "pitch": 0.0, "posture": "HEAD_TURN_LEFT", "gaze_direction": "LEFT"}
    }
    all_faces = [candidate_a, candidate_b, candidate_c]

    # Evaluate A: turns right towards B
    is_a_pg, target_a, _, _ = behaviour_service.evaluate_peer_gaze(candidate_a, all_faces)
    assert is_a_pg is True
    assert target_a == "trk-B"

    # Evaluate B: frontal, looking at own screen
    is_b_pg, target_b, _, _ = behaviour_service.evaluate_peer_gaze(candidate_b, all_faces)
    assert is_b_pg is False
    assert target_b is None

    # Evaluate C: turns left towards B
    is_c_pg, target_c, _, _ = behaviour_service.evaluate_peer_gaze(candidate_c, all_faces)
    assert is_c_pg is True
    assert target_c == "trk-B"


# ==============================================================================
# TEST 9: Unknown person remains UNKNOWN. No identity leakage.
# ==============================================================================
def test_unknown_person_remains_unknown():
    candidate_a = {
        "tracking_id": "trk-cand-01",
        "student_id": "std-001",
        "student_name": "Jay Gadhave",
        "identity_status": "IDENTIFIED",
        "bbox": {"x": 0.20, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {"yaw": 24.0, "pitch": 0.0, "posture": "HEAD_TURN_RIGHT", "gaze_direction": "RIGHT"}
    }
    unknown_b = {
        "tracking_id": "trk-unk-99",
        "student_id": None,
        "student_name": None,
        "identity_status": "UNKNOWN",
        "bbox": {"x": 0.65, "y": 0.30, "width": 0.18, "height": 0.22},
        "head_pose": {"yaw": 0.0, "pitch": 0.0, "posture": "FRONTAL", "gaze_direction": "CENTER"}
    }
    all_faces = [candidate_a, unknown_b]

    is_peer_gaze, target_tid, target_sid, metrics = behaviour_service.evaluate_peer_gaze(
        candidate_face=candidate_a,
        other_faces=all_faces
    )

    assert is_peer_gaze is True
    assert target_tid == "trk-unk-99"
    # Target student_id must remain None, identity must NOT be leaked or altered
    assert target_sid is None
    assert unknown_b["identity_status"] == "UNKNOWN"
    assert unknown_b["student_name"] is None


# ==============================================================================
# TEST 10: Existing MOBILE_PHONE_DETECTED behaviour still works.
# ==============================================================================
def test_existing_mobile_phone_detection_preserved():
    phone_ev = BehaviourEvent(
        event_id="beh-phone-01",
        exam_session_id="session-01",
        camera_id="cam-01",
        tracking_id="trk-cand-01",
        behaviour_type="MOBILE_PHONE_DETECTED",
        confidence=0.88,
        timestamp=datetime.now(timezone.utc),
        duration_seconds=6.0,
        is_continuous=True
    )

    result = suspicion_service.calculate_suspicion([phone_ev])
    # Base weight 45 + duration bonus
    assert result.score >= 40
    assert any(factor["type"] == "MOBILE_PHONE_DETECTED" for factor in result.contributing_factors)


# ==============================================================================
# TEST 11: Existing HEAD_TURN_LEFT/RIGHT behaviour still works.
# ==============================================================================
def test_existing_head_turn_postures_preserved():
    # Canonical landmarks for left and right turns
    landmarks_left = [
        (260.0, 200.0), (330.0, 200.0), (265.0, 250.0), (265.0, 310.0), (315.0, 310.0)
    ]
    res_left = head_pose_service.estimate_pose_from_landmarks(landmarks_left)
    assert res_left.yaw < -settings.HEAD_POSE_YAW_THRESHOLD
    assert res_left.posture == "HEAD_TURN_LEFT"
    assert res_left.is_looking_away is True

    landmarks_right = [
        (250.0, 200.0), (320.0, 200.0), (315.0, 250.0), (275.0, 310.0), (325.0, 310.0)
    ]
    res_right = head_pose_service.estimate_pose_from_landmarks(landmarks_right)
    assert res_right.yaw > settings.HEAD_POSE_YAW_THRESHOLD
    assert res_right.posture == "HEAD_TURN_RIGHT"
    assert res_right.is_looking_away is True


# ==============================================================================
# TEST 12: Existing temporal deduplication still works.
# ==============================================================================
def test_temporal_deduplication_and_reset():
    subject_id = "trk-cand-01"

    # Start peer gaze
    temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True, confidence=0.85)
    obs = temporal_service._active_states[subject_id]["PEER_GAZE"]
    obs.started_at = datetime.now(timezone.utc) - timedelta(seconds=2.0)

    # Frame 2: same active state, duration accumulates, no duplicate objects created
    is_cont, dur = temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True, confidence=0.90)
    assert is_cont is True
    assert dur >= 2.0
    assert len(temporal_service._active_states[subject_id]) == 1

    # End peer gaze (returned to frontal)
    temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=False)
    assert "PEER_GAZE" not in temporal_service._active_states[subject_id]
    assert len(temporal_service._event_history[subject_id]) == 1

    # Later: fresh peer gaze starts at 0.0 seconds
    is_cont_new, dur_new = temporal_service.update_observation_state(subject_id, "PEER_GAZE", is_active=True)
    assert is_cont_new is False
    assert dur_new == 0.0


# ==============================================================================
# TEST 13: Existing ESP32 alert lifecycle still works.
# ==============================================================================
def test_esp32_alert_lifecycle():
    # Register test device
    iot_service._devices["ESP32-TEST"] = {
        "device_id": "ESP32-TEST",
        "status": "ONLINE",
        "buzzer_status": "READY",
        "last_seen_at": datetime.now(timezone.utc)
    }

    def _drive(coro):
        try:
            coro.send(None)
            return None
        except StopIteration as e:
            return e.value

    # Low severity alert does not dispatch to hardware
    low_alert = {
        "alert_id": "00000000-0000-0000-0000-000000000001",
        "severity": "LOW",
        "alert_type": "PEER_GAZE",
        "exam_session_id": "00000000-0000-0000-0000-000000000002"
    }
    cmd_low = _drive(iot_service.dispatch_alert_for_infraction(low_alert, device_id="ESP32-TEST"))
    assert cmd_low is None

    # High severity alert dispatches hardware command
    high_alert = {
        "alert_id": "00000000-0000-0000-0000-000000000003",
        "severity": "HIGH",
        "alert_type": "PROLONGED_PEER_GAZE",
        "exam_session_id": "00000000-0000-0000-0000-000000000002"
    }
    cmd_high = _drive(iot_service.dispatch_alert_for_infraction(high_alert, device_id="ESP32-TEST"))
    assert cmd_high is not None
    assert cmd_high.command == "ALERT"
    assert cmd_high.buzzer is True
    assert cmd_high.led is True

    # Immediate duplicate is suppressed by cooldown
    cmd_dup = _drive(iot_service.dispatch_alert_for_infraction(high_alert, device_id="ESP32-TEST"))
    assert cmd_dup is None
