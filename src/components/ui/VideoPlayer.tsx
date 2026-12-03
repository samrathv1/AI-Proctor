'use client';

import React, { useState, useRef, useEffect, useCallback } from 'react';
import { DetectionBox } from './DetectionBox';
import { 
  Maximize2, Minimize2, Camera, Eye, Scan, Radio, 
  Volume2, ShieldCheck, AlertTriangle, Layers, Video as VideoIcon,
  RefreshCw, Power, Play, Pause, FastForward, CheckCircle2,
  HardDrive, Activity
} from 'lucide-react';
import { cn } from '@/lib/utils';

export interface NormalizedBBox {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Validates and normalizes bounding box coordinates from either 'bounding_box'
 * or 'bbox' aliases. Returns null if missing, non-numeric, or non-visual.
 */
export function extractValidBBox(item: any): NormalizedBBox | null {
  if (!item || typeof item !== 'object') return null;

  // Dual-key alias check: backend returns 'bounding_box', frontend may alias 'bbox'
  const rawBox = item.bounding_box || item.bbox;
  if (!rawBox || typeof rawBox !== 'object') return null;

  const x = Number(rawBox.x);
  const y = Number(rawBox.y);
  const width = Number(rawBox.width);
  const height = Number(rawBox.height);

  // Validate finite numeric values
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
    return null;
  }

  // Visual bounding box requires positive dimension
  if (width <= 0 || height <= 0) {
    return null;
  }

  // Safely clamp normalized coordinates between 0 and 1
  return {
    x: Math.max(0, Math.min(1, x)),
    y: Math.max(0, Math.min(1, y)),
    width: Math.max(0, Math.min(1, width)),
    height: Math.max(0, Math.min(1, height)),
  };
}

interface RecognizedFaceItem {
  face_index: number;
  tracking_id: string;
  bounding_box?: NormalizedBBox;
  bbox?: NormalizedBBox;
  confidence?: number;
  similarity: number;
  identity_status: 'IDENTIFIED' | 'UNCERTAIN' | 'UNKNOWN';
  student_id: string | null;
  student_name: string | null;
  student_roll: string | null;
  head_pose?: {
    yaw: number;
    pitch: number;
    roll: number;
    posture: string;
    is_looking_away: boolean;
    confidence: number;
  };
}

interface DetectedObjectItem {
  id?: string;
  detection_type: string;
  label?: string;
  confidence: number;
  bounding_box?: NormalizedBBox;
  bbox?: NormalizedBBox;
  is_violation?: boolean;
}

interface VideoPlayerProps {
  cameraName?: string;
  sourceType?: 'IP_CAMERA' | 'WEBCAM' | 'VIDEO';
  showDetections?: boolean;
  examId?: string;
  examSessionId?: string;
  onAnalysisUpdate?: (analysis: any) => void;
  onAlertTriggered?: (info: { student: string; label: string; confidence: number }) => void;
  className?: string;
}

const FASTAPI_URL = (process.env.NEXT_PUBLIC_FASTAPI_URL || process.env.NEXT_PUBLIC_API_URL || 'http://localhost:8000').replace(/\/+$/, '');
const API_KEY = process.env.NEXT_PUBLIC_FASTAPI_KEY || 'dev-proctor-secret-key';

export function VideoPlayer({
  cameraName = 'Option 1: Laptop Web Camera',
  sourceType = 'WEBCAM',
  showDetections = true,
  examId = '00000000-0000-0000-0000-000000000001',
  examSessionId,
  onAnalysisUpdate,
  onAlertTriggered,
  className,
}: VideoPlayerProps) {
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [showOverlays, setShowOverlays] = useState(true);
  const [showScanline, setShowScanline] = useState(true);
  const [showMesh, setShowMesh] = useState(false);
  const [currentTime, setCurrentTime] = useState('');
  const [isWebcamActive, setIsWebcamActive] = useState(false);
  const [webcamPermissionDenied, setWebcamPermissionDenied] = useState(false);

  // Real AI Pipeline results from continuous webcam frames
  const [realFaces, setRealFaces] = useState<RecognizedFaceItem[]>([]);
  const [realObjects, setRealObjects] = useState<DetectedObjectItem[]>([]);

  // Recorded video simulation / job telemetry state
  const [isVideoPlaying, setIsVideoPlaying] = useState(true);
  const [videoProgress, setVideoProgress] = useState(42.5); // %
  const [framesProcessed, setFramesProcessed] = useState(765);
  const totalFrames = 1800;

  // Real-time telemetry & backpressure stats (start at 0, no mock numbers)
  const [captureFps, setCaptureFps] = useState(0);
  const [aiProcessingFps, setAiProcessingFps] = useState(0);
  const [droppedFramesPerSec, setDroppedFramesPerSec] = useState(0);
  const [latencyMs, setLatencyMs] = useState(0);
  const [queueDepth, setQueueDepth] = useState(0);

  const containerRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const isProcessingFrameRef = useRef<boolean>(false);
  const latestPendingFrameRef = useRef<string | null>(null);
  const capturedFramesCountRef = useRef<number>(0);

  // Helper to reliably attach MediaStream, unmute video, and initiate playback
  const attachStreamToVideo = useCallback((videoEl: HTMLVideoElement, stream: MediaStream) => {
    try {
      videoEl.srcObject = stream;
      videoEl.muted = true;
      videoEl.defaultMuted = true;
      videoEl.playsInline = true;

      const playPromise = videoEl.play();
      if (playPromise !== undefined) {
        playPromise.catch((err) => {
          console.warn('Initial video.play() deferred to loadedmetadata:', err);
          videoEl.onloadedmetadata = () => {
            videoEl.play().catch((e) => console.error('video.play() failed on metadata load:', e));
          };
        });
      }
    } catch (err) {
      console.error('Failed to attach stream to video element:', err);
    }
  }, []);

  // Cleanup media tracks on unmount
  useEffect(() => {
    return () => {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
    };
  }, []);

  // Live timestamp updates
  useEffect(() => {
    const timer = setInterval(() => {
      const now = new Date();
      setCurrentTime(
        `${now.toLocaleDateString()} ${now.toLocaleTimeString()}.${String(now.getMilliseconds()).padStart(3, '0')}`
      );
    }, 100);
    return () => clearInterval(timer);
  }, []);

  // Recorded video progress ticker
  useEffect(() => {
    if (sourceType !== 'VIDEO' || !isVideoPlaying) return;
    const progressTimer = setInterval(() => {
      setVideoProgress((prev) => {
        if (prev >= 100) return 0;
        return Number((prev + 0.4).toFixed(1));
      });
      setFramesProcessed((prev) => (prev >= totalFrames ? 0 : prev + 7));
    }, 500);
    return () => clearInterval(progressTimer);
  }, [sourceType, isVideoPlaying]);

  // Handle Laptop Webcam Start / Stop
  const toggleWebcam = useCallback(async () => {
    if (isWebcamActive) {
      if (mediaStreamRef.current) {
        mediaStreamRef.current.getTracks().forEach((track) => track.stop());
        mediaStreamRef.current = null;
      }
      if (videoRef.current) {
        videoRef.current.srcObject = null;
      }
      setIsWebcamActive(false);
      setRealFaces([]);
      setRealObjects([]);
      setCaptureFps(0);
      setLatencyMs(0);
      setAiProcessingFps(0);
    } else {
      try {
        setWebcamPermissionDenied(false);
        let stream: MediaStream;
        try {
          stream = await navigator.mediaDevices.getUserMedia({ 
            video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 30 } }, 
            audio: false 
          });
        } catch {
          // Fallback to default constraints if 720p constraints not supported
          stream = await navigator.mediaDevices.getUserMedia({ 
            video: true, 
            audio: false 
          });
        }

        mediaStreamRef.current = stream;

        if (videoRef.current) {
          attachStreamToVideo(videoRef.current, stream);
        }

        setIsWebcamActive(true);
      } catch (err) {
        console.error('Webcam permission not granted or device not present:', err);
        setWebcamPermissionDenied(true);
        setIsWebcamActive(false);
        setCaptureFps(0);
      }
    }
  }, [isWebcamActive, attachStreamToVideo]);

  // Defensive effect: ensure video element gets stream if mounted or updated
  useEffect(() => {
    if (isWebcamActive && mediaStreamRef.current && videoRef.current) {
      if (videoRef.current.srcObject !== mediaStreamRef.current) {
        attachStreamToVideo(videoRef.current, mediaStreamRef.current);
      }
    }
  }, [isWebcamActive, attachStreamToVideo]);

  // Track actual FPS window
  useEffect(() => {
    if (!isWebcamActive || sourceType !== 'WEBCAM') return;
    const fpsTimer = setInterval(() => {
      setCaptureFps(capturedFramesCountRef.current);
      capturedFramesCountRef.current = 0;
    }, 1000);
    return () => clearInterval(fpsTimer);
  }, [isWebcamActive, sourceType]);

  // Continuous Frame Transmission to Real Backend AI Pipeline (Latest-Frame Strategy)
  // Maintains strictly ONE in-flight request at any time while continuously capturing
  // the freshest webcam frame. Intermediate stale frames are discarded to prevent queues.
  useEffect(() => {
    if (!isWebcamActive || sourceType !== 'WEBCAM') return;

    let isSubscribed = true;
    let consecutiveDrops = 0;

    const sendFrame = async (base64Data: string) => {
      if (!isSubscribed) return;
      isProcessingFrameRef.current = true;
      const tStart = performance.now();

      try {
        const resolvedExamId = examId === 'exam-01' ? '00000000-0000-0000-0000-000000000001' : (examId || '00000000-0000-0000-0000-000000000001');
        const res = await fetch(`${FASTAPI_URL}/api/v1/monitoring/frame`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-API-Key': API_KEY,
          },
          body: JSON.stringify({
            camera_id: 'cam-01',
            exam_session_id: examSessionId || `ses-${resolvedExamId}`,
            exam_id: resolvedExamId,
            frame_base64: base64Data,
          }),
        });

        if (res.ok && isSubscribed) {
          const data = await res.json();
          const latency = Math.round(performance.now() - tStart);
          setLatencyMs(latency);
          setAiProcessingFps(Number((1000 / Math.max(latency, 25)).toFixed(1)));
          setQueueDepth(latestPendingFrameRef.current ? 1 : 0);
          consecutiveDrops = 0;
          setDroppedFramesPerSec(0);

          setRealFaces(data.recognized_faces || []);
          setRealObjects(data.detected_objects || []);

          if (data.recognized_faces && data.recognized_faces.length > 0) {
            console.log("[REAL_HEAD_POSE_RESPONSE]", data.recognized_faces.map((face: any) => ({
              tracking_id: face.tracking_id,
              student_name: face.student_name,
              identity_status: face.identity_status,
              similarity: face.similarity != null ? Number((face.similarity * 100).toFixed(1)) : null,
              head_pose: face.head_pose
            })));
          }

          if (onAnalysisUpdate) {
            onAnalysisUpdate({
              ...data,
              client_telemetry: {
                captureFps: captureFps || 0,
                aiProcessingFps: Number((1000 / Math.max(latency, 25)).toFixed(1)),
                roundTripLatencyMs: latency,
                droppedFramesCount: consecutiveDrops,
                droppedFramesPerSec: droppedFramesPerSec || 0,
              },
            });
          }

          if (data.suspicion_index?.requires_alert && onAlertTriggered) {
            const topEvent = data.suspicion_index.contributing_events?.[0] || 'Suspicious Behavior';
            const studentName = data.recognized_faces?.[0]?.student_name || 'Candidate';
            onAlertTriggered({
              student: studentName,
              label: topEvent,
              confidence: Math.round(data.suspicion_index.score || 85),
            });
          }
        }
      } catch (e) {
        console.debug('Live webcam frame processing tick error:', e);
      } finally {
        isProcessingFrameRef.current = false;
        // If a fresher frame was captured while previous request was in flight, process it immediately!
        if (isSubscribed && latestPendingFrameRef.current) {
          const nextFrame = latestPendingFrameRef.current;
          latestPendingFrameRef.current = null;
          capturedFramesCountRef.current += 1;
          sendFrame(nextFrame);
        }
      }
    };

    // Fast sampling tick: captures freshest canvas frame at ~20 FPS (every 50ms)
    const samplingInterval = setInterval(() => {
      if (!videoRef.current || !canvasRef.current) return;
      const video = videoRef.current;
      const canvas = canvasRef.current;
      if (video.readyState < 2) return;

      const vw = video.videoWidth || 640;
      const vh = video.videoHeight || 480;
      const targetW = 640;
      const targetH = Math.round((vh / vw) * targetW) || 480;
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) return;

      ctx.drawImage(video, 0, 0, targetW, targetH);
      const base64Data = canvas.toDataURL('image/jpeg', 0.65);

      if (isProcessingFrameRef.current) {
        // BACKPRESSURE SAFETY: request in-flight -> retain only the newest frame, discard intermediate
        latestPendingFrameRef.current = base64Data;
        consecutiveDrops++;
        setDroppedFramesPerSec(consecutiveDrops);
        setQueueDepth(1);
      } else {
        // No request in flight -> dispatch immediately
        latestPendingFrameRef.current = null;
        capturedFramesCountRef.current += 1;
        sendFrame(base64Data);
      }
    }, 50);

    return () => {
      isSubscribed = false;
      latestPendingFrameRef.current = null;
      isProcessingFrameRef.current = false;
      clearInterval(samplingInterval);
    };
  }, [isWebcamActive, sourceType, examId, examSessionId, onAnalysisUpdate, onAlertTriggered]);

  const toggleFullscreen = () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      containerRef.current.requestFullscreen?.();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen?.();
      setIsFullscreen(false);
    }
  };

  return (
    <div
      ref={containerRef}
      className={cn(
        'group relative overflow-hidden rounded-2xl border border-white/10 bg-black shadow-2xl flex flex-col',
        isFullscreen ? 'h-screen w-screen rounded-none' : 'aspect-video w-full',
        className
      )}
    >
      {/* Hidden canvas for client frame sampling */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Top Feed Info Bar */}
      <div className="absolute top-0 inset-x-0 z-30 flex items-center justify-between bg-gradient-to-b from-black/90 via-black/50 to-transparent p-3 sm:p-4 text-xs font-mono">
        <div className="flex items-center gap-3">
          <div className="flex items-center gap-1.5 rounded-full bg-rose-500/20 px-2.5 py-0.5 border border-rose-500/40 text-rose-400 font-bold text-[11px]">
            <span className="h-2 w-2 rounded-full bg-rose-500 animate-ping" />
            <span>
              {sourceType === 'WEBCAM' ? (isWebcamActive ? 'WEBCAM LIVE' : 'WEBCAM STANDBY') :
               sourceType === 'IP_CAMERA' ? 'RTSP RTSP-TCP' : 'RECORDED MP4'}
            </span>
          </div>

          <span className="text-white font-semibold tracking-wide text-xs sm:text-sm">
            {cameraName}
          </span>

          <span className="hidden md:inline-block text-slate-400 text-[11px]">
            • YuNet + SFace Biometric Engine ({aiProcessingFps > 0 ? `${aiProcessingFps} FPS AI` : 'Standby'})
          </span>
        </div>

        <div className="flex items-center gap-2.5 text-slate-300 text-[11px]">
          <span className="hidden sm:inline-block text-cyan-400 font-bold">
            {currentTime}
          </span>
          <span className="bg-slate-900/80 px-2 py-0.5 rounded border border-white/10 text-emerald-400">
            {captureFps} Ingest FPS
          </span>
          <span className="bg-slate-900/80 px-2 py-0.5 rounded border border-white/10 text-sky-400">
            {latencyMs > 0 ? `${latencyMs}ms Latency` : '-- Latency'}
          </span>
        </div>
      </div>

      {/* Main Feed Viewport */}
      <div className="relative flex-1 w-full h-full overflow-hidden bg-slate-950 flex items-center justify-center select-none">
        {/* Real HTML5 Video Element - ALWAYS mounted to avoid null ref lifecycle race conditions */}
        <video
          ref={videoRef}
          autoPlay
          playsInline
          muted
          className={cn(
            'w-full h-full object-cover block transition-opacity duration-200',
            sourceType === 'WEBCAM' && isWebcamActive
              ? 'relative z-10 opacity-100'
              : 'hidden absolute inset-0 z-0 opacity-0 pointer-events-none'
          )}
        />

        {/* Standby / Placeholder View when webcam is NOT active or other camera source */}
        {(sourceType !== 'WEBCAM' || !isWebcamActive) && (
          <div className="relative w-full h-full bg-[#070b12] flex items-center justify-center z-10">
            <svg
              className="absolute inset-0 w-full h-full opacity-30"
              viewBox="0 0 1280 720"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
            >
              <defs>
                <pattern id="cam-grid" width="40" height="40" patternUnits="userSpaceOnUse">
                  <path d="M 40 0 L 0 0 0 40" fill="none" stroke="#1e293b" strokeWidth="0.8" />
                </pattern>
              </defs>
              <rect width="100%" height="100%" fill="url(#cam-grid)" />
            </svg>

            {/* Source Specific Overlay Indicator */}
            <div className="absolute top-16 left-4 z-20 flex flex-col gap-1.5 font-mono text-[11px]">
              {sourceType === 'WEBCAM' && !isWebcamActive && (
                <div className="rounded-xl bg-slate-950/85 p-3.5 border border-cyan-500/30 text-cyan-300 backdrop-blur-md max-w-sm">
                  <div className="font-bold flex items-center gap-2 text-white">
                    <Camera className="h-4 w-4 text-cyan-400" />
                    <span>REAL-TIME WEBCAM PROCTORING CONSOLE</span>
                  </div>
                  <div className="text-[11px] text-slate-300 mt-1.5 leading-relaxed">
                    Click <strong className="text-cyan-400">&apos;Start Live Webcam&apos;</strong> below to grant browser camera access and initiate continuous biometric recognition.
                  </div>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Laser Scan Line Overlay */}
        {showScanline && isWebcamActive && (
          <div className="pointer-events-none absolute inset-x-0 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent opacity-40 shadow-[0_0_15px_#22d3ee] animate-scanline z-20" />
        )}

        {/* 3D Anthropometric Mesh Grid Overlay */}
        {showMesh && isWebcamActive && (
          <div className="pointer-events-none absolute inset-0 bg-[radial-gradient(#22d3ee_1px,transparent_1px)] [background-size:24px_24px] opacity-25 z-20" />
        )}

        {/* REAL-TIME AI BOUNDING BOXES & RECOGNITION OVERLAYS */}
        {showOverlays && showDetections && isWebcamActive && (
          <div className="pointer-events-none absolute inset-0 z-20">
            {/* Real Faces from YuNet + SFace */}
            {realFaces.map((face) => {
              const bbox = extractValidBBox(face);
              if (!bbox) return null;

              const isIdentified = face.identity_status === 'IDENTIFIED';
              const isUncertain = face.identity_status === 'UNCERTAIN';
              const isLookingAway = face.head_pose?.is_looking_away || false;
              const posture = face.head_pose?.posture || 'FRONTAL';

              return (
                <div
                  key={`face-${face.face_index}-${face.tracking_id}`}
                  className={cn(
                    'absolute border-2 rounded-xl transition-all duration-150 pointer-events-none shadow-lg',
                    isIdentified
                      ? 'border-emerald-400 bg-emerald-500/10 shadow-emerald-950/40'
                      : isUncertain
                      ? 'border-amber-400 bg-amber-500/10 shadow-amber-950/40'
                      : 'border-rose-400 bg-rose-500/10 shadow-rose-950/40'
                  )}
                  style={{
                    top: `${bbox.y * 100}%`,
                    left: `${bbox.x * 100}%`,
                    width: `${bbox.width * 100}%`,
                    height: `${bbox.height * 100}%`,
                  }}
                >
                  {/* Top Candidate Identity Tag */}
                  <div className="absolute -top-7 left-0 right-0 flex items-center justify-between gap-1.5 px-2 py-0.5 rounded-md bg-slate-950/90 border border-white/10 text-[10px] font-mono text-white whitespace-nowrap shadow-md">
                    <span className="font-bold flex items-center gap-1">
                      {isIdentified ? (
                        <>
                          <CheckCircle2 className="h-3 w-3 text-emerald-400 inline" />
                          <span>{face.student_name}</span>
                          <span className="text-cyan-300">({face.student_roll})</span>
                        </>
                      ) : isUncertain ? (
                        <>
                          <AlertTriangle className="h-3 w-3 text-amber-400 inline" />
                          <span className="text-amber-300">UNCERTAIN</span>
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-3 w-3 text-rose-400 inline" />
                          <span className="text-rose-300">UNKNOWN PERSON</span>
                        </>
                      )}
                    </span>
                    <span className={cn(
                      'font-mono font-bold text-[9px]',
                      isIdentified ? 'text-emerald-400' : isUncertain ? 'text-amber-400' : 'text-rose-400'
                    )}>
                      {face.similarity != null ? `${(face.similarity * 100).toFixed(0)}%` : '--'}
                    </span>
                  </div>

                  {/* Bottom Posture / Head Turn Indicator */}
                  {face.head_pose && posture !== 'FRONTAL' && (
                    <div className="absolute -bottom-6 left-0 px-2 py-0.5 rounded-md bg-amber-950/90 border border-amber-500/40 text-[9px] font-mono text-amber-300 whitespace-nowrap shadow-md flex items-center gap-1">
                      <AlertTriangle className="h-2.5 w-2.5 text-amber-400" />
                      <span>{posture.replace(/_/g, ' ')} (Yaw: {face.head_pose.yaw != null ? face.head_pose.yaw.toFixed(1) : '0.0'}°)</span>
                    </div>
                  )}
                </div>
              );
            })}

            {/* Real Objects from YOLOv8 (Phones, Laptops, etc.) */}
            {realObjects.map((obj, idx) => {
              const bbox = extractValidBBox(obj);
              if (!bbox) return null;

              return (
                <div
                  key={`obj-${idx}`}
                  className="absolute border-2 border-rose-500 bg-rose-500/20 rounded-xl pointer-events-none shadow-lg shadow-rose-950/40"
                  style={{
                    top: `${bbox.y * 100}%`,
                    left: `${bbox.x * 100}%`,
                    width: `${bbox.width * 100}%`,
                    height: `${bbox.height * 100}%`,
                  }}
                >
                  <div className="absolute -top-6 left-0 px-2 py-0.5 rounded-md bg-rose-950/90 border border-rose-500/40 text-[10px] font-mono text-rose-300 font-bold whitespace-nowrap flex items-center gap-1">
                    <AlertTriangle className="h-3 w-3 text-rose-400" />
                    <span>{obj.label || obj.detection_type} [{(obj.confidence * 100).toFixed(0)}%]</span>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Floating Control Bar */}
      <div className="absolute bottom-0 inset-x-0 z-30 flex items-center justify-between bg-gradient-to-t from-black/95 via-black/60 to-transparent p-3 sm:p-4 text-xs">
        <div className="flex items-center gap-2">
          {/* Overlay Toggle */}
          <button
            onClick={() => setShowOverlays(!showOverlays)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 border transition-all text-xs font-medium',
              showOverlays
                ? 'bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-sm'
                : 'bg-slate-900/80 text-slate-400 border-white/10 hover:text-white'
            )}
          >
            <Scan className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">AI Overlays</span>
          </button>

          {/* Laser Scanline Toggle */}
          <button
            onClick={() => setShowScanline(!showScanline)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 border transition-all text-xs font-medium',
              showScanline
                ? 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40'
                : 'bg-slate-900/80 text-slate-400 border-white/10 hover:text-white'
            )}
          >
            <Layers className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Laser Scan</span>
          </button>

          {/* Head Pose Mesh Toggle */}
          <button
            onClick={() => setShowMesh(!showMesh)}
            className={cn(
              'flex items-center gap-1.5 rounded-lg px-2.5 py-1.5 border transition-all text-xs font-medium',
              showMesh
                ? 'bg-indigo-500/20 text-indigo-300 border-indigo-500/40'
                : 'bg-slate-900/80 text-slate-400 border-white/10 hover:text-white'
            )}
          >
            <Eye className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Head Mesh</span>
          </button>
        </div>

        <div className="flex items-center gap-2">
          {/* Source 1: Laptop Webcam Start/Stop Button */}
          {sourceType === 'WEBCAM' && (
            <button
              onClick={toggleWebcam}
              className={cn(
                'flex items-center gap-1.5 rounded-lg px-3 py-1.5 border transition-all text-xs font-bold shadow-md',
                isWebcamActive
                  ? 'bg-rose-500/20 text-rose-300 border-rose-500/40 hover:bg-rose-500 hover:text-white'
                  : 'bg-cyan-500 text-slate-950 border-cyan-400 hover:bg-cyan-400'
              )}
            >
              <Camera className="h-3.5 w-3.5" />
              <span>{isWebcamActive ? 'Stop Live Webcam' : 'Start Live Webcam'}</span>
            </button>
          )}

          {/* Fullscreen Button */}
          <button
            onClick={toggleFullscreen}
            className="rounded-lg bg-slate-900/80 p-2 text-slate-300 border border-white/10 hover:bg-slate-800 hover:text-white transition-all"
            title="Toggle Fullscreen"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </button>
        </div>
      </div>
    </div>
  );
}
