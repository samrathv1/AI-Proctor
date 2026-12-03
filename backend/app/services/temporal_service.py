from typing import Dict, Any, List, Optional, Tuple
from datetime import datetime, timezone, timedelta
from collections import deque

from backend.app.core.config import settings
from backend.app.core.logging import logger


class ActiveObservation:
    """Represents an active, continuous behavioral observation over time."""
    def __init__(self, event_type: str, confidence: float, metadata: Optional[Dict[str, Any]] = None):
        now = datetime.now(timezone.utc)
        self.event_type = event_type
        self.confidence = confidence
        self.started_at = now
        self.last_seen_at = now
        self.metadata = metadata or {}

    @property
    def duration_seconds(self) -> float:
        return (self.last_seen_at - self.started_at).total_seconds()

    def update(self, confidence: float, metadata: Optional[Dict[str, Any]] = None):
        self.last_seen_at = datetime.now(timezone.utc)
        self.confidence = max(self.confidence, confidence)
        if metadata:
            self.metadata.update(metadata)


class HistoricalEvent:
    """Archived behavioral observation in rolling time window."""
    def __init__(
        self,
        event_type: str,
        confidence: float,
        started_at: datetime,
        ended_at: datetime,
        duration_seconds: float,
        metadata: Optional[Dict[str, Any]] = None
    ):
        self.event_type = event_type
        self.confidence = confidence
        self.started_at = started_at
        self.ended_at = ended_at
        self.duration_seconds = duration_seconds
        self.metadata = metadata or {}


class TemporalBehaviourService:
    """
    Temporal Behavioral Aggregation, Frequency Analysis, and Multi-Signal Fusion Engine.
    
    CRITICAL ARCHITECTURAL SAFEGUARDS:
    1. Duration Tracking: Distinguishes momentary glances from persistent infractions.
    2. Double Counting Prevention: Continuous events have duration; they are NOT multiplied frame-by-frame.
    3. Alert Cooldown: Prevents database and realtime flooding for ongoing infractions.
    4. Explainable Evidence Timeline: Preserves ordered chronological proof for invigilator review.
    """

    def __init__(self):
        # subject_id -> { event_type -> ActiveObservation }
        self._active_states: Dict[str, Dict[str, ActiveObservation]] = {}
        # subject_id -> deque[HistoricalEvent]
        self._event_history: Dict[str, deque] = {}
        # (subject_id, alert_type) -> { "last_alert_at": datetime, "severity": str, "alert_id": str }
        self._alert_cooldowns: Dict[Tuple[str, str], Dict[str, Any]] = {}

    def update_observation_state(
        self,
        subject_id: str,
        event_type: str,
        is_active: bool,
        confidence: float = 1.0,
        metadata: Optional[Dict[str, Any]] = None
    ) -> Tuple[bool, float]:
        """
        Updates ongoing observation state for a candidate track/student.
        Returns:
            (is_continuous: bool, duration_seconds: float)
        """
        if subject_id not in self._active_states:
            self._active_states[subject_id] = {}
        if subject_id not in self._event_history:
            self._event_history[subject_id] = deque(maxlen=200)

        subject_active = self._active_states[subject_id]
        now = datetime.now(timezone.utc)

        if is_active:
            if event_type in subject_active:
                obs = subject_active[event_type]
                obs.update(confidence, metadata)
                return True, obs.duration_seconds
            else:
                # Fresh observation starts
                obs = ActiveObservation(event_type, confidence, metadata)
                subject_active[event_type] = obs
                logger.debug(f"TEMPORAL: Started observation '{event_type}' for {subject_id}")
                return False, 0.0
        else:
            # Observation concluded
            if event_type in subject_active:
                obs = subject_active.pop(event_type)
                hist = HistoricalEvent(
                    event_type=obs.event_type,
                    confidence=obs.confidence,
                    started_at=obs.started_at,
                    ended_at=now,
                    duration_seconds=obs.duration_seconds,
                    metadata=obs.metadata
                )
                self._event_history[subject_id].append(hist)
                logger.debug(
                    f"TEMPORAL: Concluded '{event_type}' for {subject_id} (duration={obs.duration_seconds:.2f}s)"
                )
                # Reset episode cooldown for both temporal service and physical IoT device
                self._alert_cooldowns.pop((subject_id, event_type), None)
                try:
                    from backend.app.services.iot_service import iot_service
                    iot_service.reset_cooldown(alert_type=event_type)
                except Exception:
                    pass
                return False, obs.duration_seconds
            return False, 0.0

    def cleanup_stale_observations(
        self,
        max_silence_seconds: float = 4.0
    ) -> List[Tuple[str, str, float]]:
        """
        Scans all active observations and concludes those that have not been observed
        for >= max_silence_seconds (disappearance timeout).
        Resets alert cooldowns so that subsequent appearances represent new cheating episodes.
        """
        now = datetime.now(timezone.utc)
        concluded: List[Tuple[str, str, float]] = []

        for subject_id, states in list(self._active_states.items()):
            for event_type, obs in list(states.items()):
                silence_dur = (now - obs.last_seen_at).total_seconds()
                if silence_dur >= max_silence_seconds:
                    states.pop(event_type)
                    hist = HistoricalEvent(
                        event_type=obs.event_type,
                        confidence=obs.confidence,
                        started_at=obs.started_at,
                        ended_at=obs.last_seen_at,
                        duration_seconds=obs.duration_seconds,
                        metadata=obs.metadata
                    )
                    if subject_id not in self._event_history:
                        self._event_history[subject_id] = deque(maxlen=200)
                    self._event_history[subject_id].append(hist)
                    self._alert_cooldowns.pop((subject_id, event_type), None)
                    for k in list(self._alert_cooldowns.keys()):
                        if len(k) > 1 and k[1] == event_type:
                            self._alert_cooldowns.pop(k, None)
                    try:
                        from backend.app.services.iot_service import iot_service
                        iot_service.reset_cooldown(alert_type=event_type)
                    except Exception:
                        pass
                    concluded.append((subject_id, event_type, obs.duration_seconds))
                    logger.info(
                        f"TEMPORAL: Concluded stale observation '{event_type}' for {subject_id} "
                        f"after {silence_dur:.1f}s silence >= {max_silence_seconds}s threshold. "
                        f"Episode reset (duration was {obs.duration_seconds:.2f}s)."
                    )

        return concluded

    def get_active_duration(self, subject_id: str, event_type: str) -> float:
        """Returns the current continuous duration in seconds of an active observation."""
        obs = self._active_states.get(subject_id, {}).get(event_type)
        if obs:
            return obs.duration_seconds
        return 0.0

    def get_event_frequency_in_window(
        self,
        subject_id: str,
        event_type: str,
        window_seconds: float = 60.0
    ) -> int:
        """
        Counts occurrences of an event type within a rolling time window.
        Includes both archived completed events and active continuous observations.
        """
        now = datetime.now(timezone.utc)
        cutoff = now - timedelta(seconds=window_seconds)
        count = 0

        # Check historical archive
        history = self._event_history.get(subject_id, deque())
        for ev in history:
            if ev.event_type == event_type and ev.ended_at >= cutoff:
                count += 1

        # Check active state
        if event_type in self._active_states.get(subject_id, {}):
            count += 1

        return count

    def can_trigger_alert(
        self,
        subject_id: str,
        alert_type: str,
        cooldown_seconds: float = 30.0
    ) -> bool:
        """
        Checks whether an alert cooldown window has passed to prevent duplicate spam.
        """
        key = (subject_id, alert_type)
        record = self._alert_cooldowns.get(key)
        if not record:
            return True

        elapsed = (datetime.now(timezone.utc) - record["last_alert_at"]).total_seconds()
        return elapsed >= cooldown_seconds

    def record_alert_dispatched(
        self,
        subject_id: str,
        alert_type: str,
        severity: str,
        alert_id: Optional[str] = None
    ):
        """Records an alert dispatch timestamp for cooldown tracking."""
        key = (subject_id, alert_type)
        self._alert_cooldowns[key] = {
            "last_alert_at": datetime.now(timezone.utc),
            "severity": severity,
            "alert_id": alert_id
        }

    def reset_alert_cooldown(self, subject_id: Optional[str] = None, alert_type: Optional[str] = None):
        """Resets the alert cooldown for a subject and/or event type."""
        if subject_id and alert_type:
            self._alert_cooldowns.pop((subject_id, alert_type), None)
        elif alert_type:
            keys_to_pop = [k for k in self._alert_cooldowns if len(k) > 1 and k[1] == alert_type]
            for k in keys_to_pop:
                self._alert_cooldowns.pop(k, None)
        else:
            self._alert_cooldowns.clear()

    def get_evidence_timeline(self, subject_id: str, max_items: int = 15) -> List[Dict[str, Any]]:
        """
        Assembles an ordered, chronological evidence timeline for invigilator review.
        """
        timeline: List[Dict[str, Any]] = []

        # 1. Historical completed events
        history = self._event_history.get(subject_id, deque())
        for ev in history:
            timeline.append({
                "event_type": ev.event_type,
                "timestamp": ev.started_at.isoformat(),
                "duration_seconds": round(ev.duration_seconds, 2),
                "confidence": round(ev.confidence, 2),
                "is_active": False,
                "metadata": ev.metadata
            })

        # 2. Currently active observations
        active_map = self._active_states.get(subject_id, {})
        for ev_type, obs in active_map.items():
            timeline.append({
                "event_type": obs.event_type,
                "timestamp": obs.started_at.isoformat(),
                "duration_seconds": round(obs.duration_seconds, 2),
                "confidence": round(obs.confidence, 2),
                "is_active": True,
                "metadata": obs.metadata
            })

        # Sort chronologically by timestamp
        timeline.sort(key=lambda x: x["timestamp"])
        return timeline[-max_items:]

    def get_temporal_telemetry(self, subject_id: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Returns active temporal observations with their real accumulated duration,
        configured escalation thresholds, progress ratio, and escalation status
        for live physical verification diagnostics.
        """
        thresholds = {
            "MOBILE_PHONE_DETECTED": getattr(settings, "PHONE_PERSISTENCE_THRESHOLD", 2.0),
            "PEER_GAZE": getattr(settings, "PEER_GAZE_PROLONGED_THRESHOLD", 3.0),
            "PROLONGED_PEER_GAZE": getattr(settings, "PEER_GAZE_PROLONGED_THRESHOLD", 3.0),
            "POSSIBLE_DESK_PEEK": getattr(settings, "DESK_PEEK_DURATION_THRESHOLD", 2.0),
            "DESK_PEEKING": getattr(settings, "DESK_PEEK_DURATION_THRESHOLD", 2.0),
            "LOOKING_AWAY": getattr(settings, "LOOKING_AWAY_DURATION_THRESHOLD", 3.0),
            "FACE_NOT_VISIBLE": getattr(settings, "FACE_ABSENCE_DURATION_THRESHOLD", 5.0),
            "SIDEWAYS_GAZE": 4.0,
            "PROLONGED_SIDEWAYS_GAZE": 4.0,
            "HEAD_TURN_LEFT": 1.0,
            "HEAD_TURN_RIGHT": 1.0,
            "LOOKING_DOWN": 1.0,
            "LOOKING_UP": 1.0,
            "MULTIPLE_PERSONS": 2.0,
            "PERSON_INTERACTION": 1.5,
        }

        results: List[Dict[str, Any]] = []
        now = datetime.now(timezone.utc)

        subjects = [subject_id] if subject_id else list(self._active_states.keys())

        for s in subjects:
            active_dict = self._active_states.get(s, {})
            for ev_type, obs in active_dict.items():
                dur = obs.duration_seconds
                thresh = thresholds.get(ev_type, 2.0)
                prog = min(100.0, round((dur / thresh) * 100.0, 1)) if thresh > 0 else 100.0
                is_esc = dur >= thresh
                results.append({
                    "subject_id": s,
                    "event_type": ev_type,
                    "current_duration": round(dur, 2),
                    "threshold_seconds": round(thresh, 2),
                    "progress_percent": prog,
                    "is_escalated": is_esc,
                    "is_active": True,
                    "confidence": round(obs.confidence, 2),
                    "last_seen_seconds_ago": round((now - obs.last_seen_at).total_seconds(), 2),
                    "metadata": obs.metadata
                })

        return results

    def clear(self):
        """Clears all in-memory states (used in test teardown)."""
        self._active_states.clear()
        self._event_history.clear()
        self._alert_cooldowns.clear()


temporal_service = TemporalBehaviourService()
