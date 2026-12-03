from typing import Optional, List, Dict, Any
from pydantic import BaseModel, Field
from datetime import datetime, timezone


# ==============================================================================
# ENROLLMENT & RECOGNITION REQUESTS
# ==============================================================================

class StudentRegisterRequest(BaseModel):
    name: str = Field(..., description="Student full name")
    roll_number: str = Field(..., description="Unique institutional roll number")
    email: str = Field(..., description="Student email address")
    class_name: Optional[str] = Field("CS-2026", description="Cohort or class code")
    department: Optional[str] = Field("Computer Science & Engineering", description="Academic department")
    student_code: Optional[str] = Field(None, description="Optional custom student code")


class StudentLoginRequest(BaseModel):
    identifier: str = Field(..., description="Student ID, roll number, email, or student code")


class FaceEnrollmentRequest(BaseModel):
    student_id: str = Field(..., description="Target student UUID")
    exam_id: Optional[str] = Field(None, description="Target examination UUID for scoped invalidation and roster binding")
    image_base64: Optional[str] = Field(None, description="Base64 encoded face image")
    notes: Optional[str] = Field(None, description="Enrollment notes or station ID")



class FrameAnalysisRequest(BaseModel):
    camera_id: str = Field(..., description="Camera identifier (e.g. cam-01)")
    exam_session_id: str = Field(..., description="Active exam session UUID")
    exam_id: str = Field(..., description="Associated exam UUID")
    frame_base64: Optional[str] = Field(None, description="Frame image data")
    timestamp: Optional[datetime] = Field(default_factory=lambda: datetime.now(timezone.utc))


# ==============================================================================
# VIDEO WORKER REQUESTS
# ==============================================================================

class VideoProcessRequest(BaseModel):
    exam_id: str = Field(..., description="Target exam UUID")
    video_reference: str = Field(..., description="Storage path or URI in exam-videos bucket")
    camera_id: Optional[str] = Field("cam-recorded", description="Logical camera identifier")
    callback_url: Optional[str] = Field(None, description="Optional webhook for processing completion")


# ==============================================================================
# ALERT & INCIDENT REQUESTS
# ==============================================================================

class AlertCreateRequest(BaseModel):
    exam_session_id: str
    exam_id: str
    student_id: Optional[str] = None
    camera_id: Optional[str] = None
    alert_type: str = Field(..., description="Alert classification (e.g. MOBILE_PHONE)")
    severity: str = Field(default="HIGH", description="LOW | MEDIUM | HIGH | CRITICAL")
    confidence: int = Field(default=85, ge=0, le=100)
    suspicion_score: int = Field(default=80, ge=0, le=100)
    title: str
    description: str
    evidence_storage_path: Optional[str] = None


class AlertReviewRequest(BaseModel):
    status: str = Field(..., description="CONFIRMED | DISMISSED | REVIEWING")
    reviewer_notes: Optional[str] = None


from pydantic import BaseModel, Field, model_validator


# ==============================================================================
# IOT & ESP32 REQUESTS
# ==============================================================================

class IoTDeviceRegisterRequest(BaseModel):
    device_id: str = Field(..., description="Unique device identifier (e.g. ESP32-PROCTOR-01)")
    device_name: str = Field(default="Examination Hall Alert Beacon", description="Human-readable device name")
    device_type: str = Field(default="ESP32_ALERT_BEACON", description="Device type / variant")
    firmware_version: str = Field(default="1.0.0", description="Firmware version")
    ip_address: str = Field(default="192.168.1.100", description="Current IP address")
    mac_address: Optional[str] = Field(None, description="MAC address")
    location: str = Field(default="Hall 304 - Engineering Wing B", description="Physical location")
    capabilities: List[str] = Field(default_factory=lambda: ["LED", "BUZZER"], description="Hardware capabilities")


class IoTCommandRequest(BaseModel):
    device_id: str
    command: str = Field(..., description="BUZZER_TRIGGER | LED_WARNING | LED_ALARM | ALERT")
    exam_session_id: Optional[str] = None
    alert_id: Optional[str] = None
    duration_ms: Optional[int] = Field(default=1500, description="Duration for buzzer/LED burst")
    severity: Optional[str] = Field(default="HIGH", description="Alert severity: HIGH | CRITICAL")
    pattern: Optional[str] = Field(default="PULSE", description="Actuation pattern: SINGLE | PULSE | RAPID")


class IoTHeartbeatRequest(BaseModel):
    device_uid: Optional[str] = None
    device_id: Optional[str] = None
    ip_address: str = "192.168.1.10"
    firmware_version: str = "1.0.0"
    uptime_seconds: Optional[int] = 0
    led_ready: Optional[bool] = True
    buzzer_ready: Optional[bool] = True
    battery_level: Optional[float] = None
    rssi: Optional[int] = None

    @model_validator(mode="before")
    @classmethod
    def populate_device_id_uid(cls, values: Any) -> Any:
        if isinstance(values, dict):
            uid = values.get("device_uid") or values.get("device_id")
            if uid:
                values["device_uid"] = uid
                values["device_id"] = uid
        return values


class IoTCommandAckRequest(BaseModel):
    device_id: str = Field(..., description="ESP32 device identifier")
    command_id: str = Field(..., description="UUID / ID of the acknowledged command")
    status: str = Field(default="ACKNOWLEDGED", description="ACKNOWLEDGED | ALREADY_PROCESSED | FAILED")
    received_at: Optional[str] = None
    led_activated: bool = True
    buzzer_activated: bool = True
    error_message: Optional[str] = None


class IoTManualTestRequest(BaseModel):
    action: str = Field(..., description="LED_TEST | BUZZER_TEST | FULL_ALARM_TEST")
    duration_ms: Optional[int] = Field(default=2000, description="Duration of test actuation in ms")
    led_color: Optional[str] = Field(default="#ef4444", description="Hex LED color if RGB supported")


# ==============================================================================
# COMMON VIDEO & CAMERA STREAM REQUESTS
# ==============================================================================

class ManualIdentityMappingRequest(BaseModel):
    tracking_id: str = Field(..., description="Target candidate tracking ID (e.g. trk-cam-01-017)")
    student_id: str = Field(..., description="Target student UUID from roster to map")
    invigilator_id: str = Field(default="invigilator-01", description="Invigilator/Admin performing audit override")
    notes: Optional[str] = Field(None, description="Optional reasoning or seat correlation notes")


class CameraStreamControlRequest(BaseModel):
    camera_id: str = Field(..., description="Logical camera identifier (e.g. cam-01)")
    action: str = Field(..., description="START | STOP | RESTART")
    exam_id: Optional[str] = Field(None, description="Active exam UUID")
    exam_session_id: Optional[str] = Field(None, description="Active exam session UUID")
    rtsp_url: Optional[str] = Field(None, description="Backend-only RTSP URI for IP cameras")

