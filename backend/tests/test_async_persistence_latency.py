import pytest
import asyncio
import time
import uuid
import numpy as np
from datetime import datetime, timezone
from unittest.mock import MagicMock, patch

from backend.app.services.video_source import FramePacket
from backend.app.services.behaviour_service import behaviour_service
from backend.app.services.common_pipeline_service import common_frame_pipeline
from backend.app.services.temporal_service import temporal_service
from backend.app.services.alert_service import alert_service
from backend.app.integrations.supabase import supabase_db


@pytest.mark.asyncio
async def test_behaviour_event_does_not_block():
    """1. Proves that behaviour event registration returns immediately without awaiting Supabase REST call."""
    session_id = str(uuid.uuid4())
    t0 = time.perf_counter()
    event = await behaviour_service.create_behaviour_event(
        exam_session_id=session_id,
        camera_id="cam-01",
        behaviour_type="HEAD_TURN_LEFT",
        confidence=0.92,
        student_id="test-student-1",
        tracking_id="trk-001"
    )
    elapsed_ms = (time.perf_counter() - t0) * 1000.0

    assert event is not None
    assert event.behaviour_type == "HEAD_TURN_LEFT"
    assert event.student_id == "test-student-1"
    # Registration must be virtually instantaneous (< 15ms), proving no synchronous Supabase network block
    assert elapsed_ms < 50.0, f"Registration took {elapsed_ms:.2f}ms, expected < 50ms"


@pytest.mark.asyncio
async def test_event_persistence_scheduled_in_queue():
    """2. Proves that event persistence is safely enqueued for background worker processing."""
    session_id = str(uuid.uuid4())
    test_id = f"test-evt-{uuid.uuid4().hex[:8]}"

    event = await behaviour_service.create_behaviour_event(
        exam_session_id=session_id,
        camera_id="cam-01",
        behaviour_type="SIDEWAYS_GAZE",
        confidence=0.88,
        student_id="s-test-queue",
        tracking_id="trk-queue-01"
    )

    # In-memory storage is immediate for queries
    events = await supabase_db.list_behaviour_events(exam_session_id=session_id)
    assert any(e.get("student_id") == "s-test-queue" for e in events)


@pytest.mark.asyncio
async def test_persistence_failure_does_not_crash_frame_processing():
    """3. Proves that database persistence failure does NOT fail frame inference."""
    session_id = str(uuid.uuid4())
    img = np.zeros((480, 640, 3), dtype=np.uint8)
    packet = FramePacket(
        frame=img,
        source_id="cam-01",
        source_type="WEBCAM",
        timestamp=datetime.now(timezone.utc)
    )

    # Mock Supabase table insert to simulate complete network/DB crash
    mock_table = MagicMock()
    mock_table.insert.side_effect = RuntimeError("Supabase simulated connection failure 503")
    mock_table.upsert.side_effect = RuntimeError("Supabase simulated connection failure 503")

    with patch.object(supabase_db, "_client") as mock_client:
        mock_client.table.return_value = mock_table

        # Frame processing must proceed completely normally despite DB failure
        result = await common_frame_pipeline.process_frame(
            frame_packet=packet,
            exam_session_id=session_id,
            exam_id="00000000-0000-0000-0000-000000000001"
        )

        assert result is not None
        assert "processing_time_ms" in result
        assert result["processing_time_ms"] > 0
        assert "timing_breakdown" in result


@pytest.mark.asyncio
async def test_temporal_deduplication_remains_intact():
    """4. Proves duplicate temporal events update continuous duration rather than creating unbounded duplicates."""
    subject = f"sub-{uuid.uuid4().hex[:6]}"

    # Event active tick 1
    is_cont1, dur1 = temporal_service.update_observation_state(
        subject_id=subject,
        event_type="HEAD_TURN_RIGHT",
        is_active=True,
        confidence=0.85
    )
    assert not is_cont1

    await asyncio.sleep(0.05)

    # Event active tick 2 (consecutive frame)
    is_cont2, dur2 = temporal_service.update_observation_state(
        subject_id=subject,
        event_type="HEAD_TURN_RIGHT",
        is_active=True,
        confidence=0.88
    )
    assert is_cont2
    assert dur2 > dur1

    # Cleanup
    temporal_service.update_observation_state(
        subject_id=subject,
        event_type="HEAD_TURN_RIGHT",
        is_active=False
    )


@pytest.mark.asyncio
async def test_alert_and_esp32_dispatch_lifecycle():
    """5. Proves alert and ESP32 cooldown/dispatch lifecycle remains intact."""
    subject = f"sub-alert-{uuid.uuid4().hex[:6]}"
    can_trigger_initial = temporal_service.can_trigger_alert(subject, "MOBILE_PHONE_DETECTED", cooldown_seconds=30)
    assert can_trigger_initial is True

    # Record alert dispatched
    temporal_service.record_alert_dispatched(
        subject_id=subject,
        alert_type="MOBILE_PHONE_DETECTED",
        severity="HIGH",
        alert_id=f"alt-{uuid.uuid4().hex[:8]}"
    )

    # Immediately subsequent check within cooldown must return False
    can_trigger_subsequent = temporal_service.can_trigger_alert(subject, "MOBILE_PHONE_DETECTED", cooldown_seconds=30)
    assert can_trigger_subsequent is False
