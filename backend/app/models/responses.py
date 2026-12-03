from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field
from datetime import datetime


# ==============================================================================
# SYSTEM & HEALTH RESPONSES
# ==============================================================================

class DependencyStatus(BaseModel):
    supabase: str
    ai_engine: str
    worker_queue: str


class HealthResponse(BaseModel):
    status: str
    service: str
    timestamp: datetime
    version: str
    dependencies: DependencyStatus


# ==============================================================================
# STUDENT & BIOMETRIC STATUS (NO RAW EMBEDDINGS)
# ==============================================================================

class StudentResponse(BaseModel):
    id: str
    student_code: str
    name: str
    roll_number: str
    email: str
    class_name: Optional[str] = None
    department: Optional[str] = None
    profile_photo_path: Optional[str] = None
    status: str = "ACTIVE"
    # STRICT SECURITY: Face embeddings are NEVER included in response models


class StudentLoginResponse(BaseModel):
    success: bool
    student: StudentResponse
    face_enrolled: bool
    enrollment_status: str  # ENROLLED | PENDING | REJECTED
    message: str


class StudentFaceProfileStatus(BaseModel):
    student_id: str
    enrollment_status: str  # ENROLLED | PENDING | REJECTED | NOT_ENROLLED
    model_version: Optional[str] = None
    quality_score: Optional[float] = None
    has_embedding: bool = False



class FaceEnrollmentResponse(BaseModel):
    student_id: str
    status: str  # NOT_IMPLEMENTED | PENDING_PROCESSING | COMPLETED
    message: str
    quality_score: Optional[float] = None
    model_version: Optional[str] = None


class ExamRosterStudentResponse(BaseModel):
    student_id: str
    name: str
    roll_number: str
    seat_number: str
    attendance_status: str
    face_verified: bool
    risk_score: int


# ==============================================================================
# VISION, RECOGNITION, DETECTION & TRACKING RESPONSES
# ==============================================================================

class BoundingBox(BaseModel):
    x: float
    y: float
    width: float
    height: float


class FaceRecognitionResult(BaseModel):
    status: str = Field(..., description="IDENTIFIED | UNKNOWN | UNCERTAIN | NO_FACE | MULTIPLE_FACES")
    student_id: Optional[str] = None
    confidence: float = Field(0.0, ge=0.0, le=1.0)
    bounding_box: Optional[BoundingBox] = None


class DetectionItem(BaseModel):
    detection_type: str = Field(..., description="PERSON | MOBILE_PHONE | UNKNOWN_PERSON | UNWANTED_OBJECT | FACE | OTHER")
    confidence: float = Field(..., ge=0.0, le=1.0)
    bounding_box: BoundingBox
    tracking_reference: Optional[str] = None
    metadata: Dict[str, Any] = Field(default_factory=dict)


class FrameDetectionResult(BaseModel):
    camera_id: str
    exam_session_id: str
    timestamp: datetime
    detections: List[DetectionItem]
    total_persons: int
    total_objects: int


class TrackingResult(BaseModel):
    tracking_id: str
    camera_id: str
    student_id: Optional[str] = None
    first_seen: datetime
    last_seen: datetime
    confidence: float
    status: str = Field(..., description="IDENTIFIED | UNKNOWN | UNCERTAIN | TEMPORARILY_NOT_VISIBLE")


# ==============================================================================
# BEHAVIOUR & SUSPICION SCORING RESPONSES
# ==============================================================================

class BehaviourEvent(BaseModel):
    event_id: str
    exam_session_id: str
    camera_id: str
    student_id: Optional[str] = None
    tracking_id: Optional[str] = None
    behaviour_type: str = Field(..., description="PERSON_DETECTED | MOBILE_PHONE_DETECTED | HEAD_TURN_LEFT | HEAD_TURN_RIGHT | LOOKING_DOWN | LOOKING_AWAY | FACE_NOT_VISIBLE | MULTIPLE_PERSONS | UNKNOWN_PERSON | REPEATED_HEAD_TURNS | UNAUTHORIZED_MATERIAL")
    confidence: float = Field(..., ge=0.0, le=1.0)
    timestamp: datetime
    duration_ms: Optional[int] = None
    duration_seconds: Optional[float] = None
    is_continuous: bool = False
    metadata: Dict[str, Any] = Field(default_factory=dict)


class SuspicionScoreResult(BaseModel):
    score: int = Field(..., ge=0, le=100, description="Calculated suspicion index")
    severity: str = Field(..., description="LOW | MEDIUM | HIGH | CRITICAL")
    contributing_events: List[str]
    contributing_factors: List[Dict[str, Any]] = Field(default_factory=list)
    evidence_timeline: List[Dict[str, Any]] = Field(default_factory=list)
    recommended_action: str = Field(..., description="NONE | MONITOR | REVIEW_EVIDENCE | TRIGGER_IOT_ALARM")
    requires_alert: bool


# ==============================================================================
# ALERT & VIDEO WORKER RESPONSES
# ==============================================================================

class AlertResponse(BaseModel):
    id: str
    exam_session_id: Optional[str] = None
    exam_id: str
    student_id: Optional[str] = None
    camera_id: Optional[str] = None
    alert_type: str
    severity: str
    confidence: int
    suspicion_score: int
    title: str
    description: str
    occurred_at: datetime
    status: str
    evidence_storage_path: Optional[str] = None


class VideoProcessJobResponse(BaseModel):
    job_id: str
    exam_id: str
    video_reference: str
    status: str = Field(..., description="QUEUED | PROCESSING | COMPLETED | FAILED | CANCELLED")
    progress_percentage: float = 0.0
    frames_processed: int = 0
    total_frames_estimate: int = 0
    duration_seconds: float = 0.0
    processing_fps: float = 0.0
    estimated_remaining_seconds: Optional[float] = None
    events_detected_count: int = 0
    alerts_generated_count: int = 0
    error_message: Optional[str] = None
    manual_mappings: Dict[str, str] = Field(default_factory=dict)
    created_at: datetime
    completed_at: Optional[datetime] = None


# ==============================================================================
# IOT & ESP32 RESPONSES
# ==============================================================================

class IoTCommandPayload(BaseModel):
    command_id: str
    command: str  # ALERT | TEST | RESET
    alert_id: Optional[str] = None
    severity: str  # HIGH | CRITICAL | TEST
    led: bool = True
    buzzer: bool = True
    duration_ms: int = 3000
    pattern: str = "PULSE"  # SINGLE | PULSE | RAPID
    created_at: datetime


class IoTDeviceStatusResponse(BaseModel):
    id: str
    device_uid: str
    device_name: str
    location: str
    ip_address: str
    status: str  # ONLINE | OFFLINE | ERROR | RECONNECTING
    buzzer_status: str
    led_status: str
    firmware_version: Optional[str] = "1.0.0"
    capabilities: List[str] = Field(default_factory=lambda: ["LED", "BUZZER"])
    uptime_seconds: Optional[int] = 0
    last_seen_at: Optional[datetime] = None
    last_command_id: Optional[str] = None
    last_command_status: Optional[str] = None


class IoTCommandResponse(BaseModel):
    event_id: str
    device_id: str
    command: str
    status: str
    timestamp: datetime
    command_payload: Optional[IoTCommandPayload] = None


class IoTDeviceRegisterResponse(BaseModel):
    device_id: str
    device_name: str
    status: str
    registered_at: datetime
    message: str


class IoTCommandAckResponse(BaseModel):
    command_id: str
    device_id: str
    status: str  # ACKNOWLEDGED | ALREADY_PROCESSED | FAILED
    acknowledged_at: datetime
    message: str
