# Multi-stage production Dockerfile for AI-Proctor FastAPI + ONNX Surveillance Engine

FROM python:3.11-slim AS model-builder

WORKDIR /models

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    libglib2.0-0 \
    libgl1 \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

# Install CPU-only PyTorch + Ultralytics solely in builder stage to export yolov8n.onnx
RUN pip install --no-cache-dir --index-url https://download.pytorch.org/whl/cpu torch torchvision \
    && pip install --no-cache-dir ultralytics onnx onnxslim

# Fetch verified model weights from official OpenCV Zoo and Ultralytics releases
RUN curl -fSL -o /models/face_detection_yunet_2023mar.onnx \
      https://github.com/opencv/opencv_zoo/raw/main/models/face_detection_yunet/face_detection_yunet_2023mar.onnx \
    && curl -fSL -o /models/face_recognition_sface_2021dec.onnx \
      https://github.com/opencv/opencv_zoo/raw/main/models/face_recognition_sface/face_recognition_sface_2021dec.onnx \
    && curl -fSL -o /models/yolov8n.pt \
      https://github.com/ultralytics/assets/releases/download/v8.2.0/yolov8n.pt \
    && python -c "from ultralytics import YOLO; YOLO('/models/yolov8n.pt').export(format='onnx', imgsz=640)" \
    && rm -f /models/yolov8n.pt


FROM python:3.11-slim AS runtime

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    HOST=0.0.0.0 \
    PORT=8000 \
    ENVIRONMENT=production \
    YOLO_MODEL_PATH=backend/models/yolov8n.onnx \
    FACE_DETECTOR_MODEL_PATH=backend/models/face_detection_yunet_2023mar.onnx \
    FACE_RECOGNITION_MODEL_PATH=backend/models/face_recognition_sface_2021dec.onnx

RUN apt-get update && apt-get install -y --no-install-recommends \
    libglib2.0-0 \
    libgl1 \
    libgomp1 \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

COPY --from=model-builder /models/*.onnx /app/backend/models/
COPY backend/app /app/backend/app

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=10s --start-period=30s --retries=3 \
    CMD python -c "import os, urllib.request; urllib.request.urlopen(f'http://127.0.0.1:{os.getenv(\"PORT\", \"8000\")}/health', timeout=5)" || exit 1

CMD ["sh", "-c", "uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT:-8000}"]
