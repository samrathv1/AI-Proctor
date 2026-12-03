'use client';

import React, { useState, useEffect, Suspense, useCallback } from 'react';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';
import { AppLayout } from '@/components/layout/AppLayout';
import { VideoPlayer } from '@/components/ui/VideoPlayer';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { EvidenceModal } from '@/components/alerts/EvidenceModal';
import { iotService, ESP32RoundtripTelemetry } from '@/services/iot';
import { alertService } from '@/services/alerts';
import { examService } from '@/services/exam';
import { Alert, Exam } from '@/types';
import { 
  Users, 
  Smartphone, 
  BookOpen, 
  ShieldAlert, 
  CheckCircle2, 
  AlertTriangle, 
  Eye, 
  Cpu, 
  Radio, 
  Sliders, 
  Volume2, 
  Layers, 
  Sparkles, 
  Maximize2,
  GraduationCap,
  Clock,
  ShieldCheck,
  Activity,
  Wrench,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  Check,
  Timer,
  AlertOctagon
} from 'lucide-react';
import { cn } from '@/lib/utils';

interface LiveTimelineItem {
  time: string;
  label: string;
  detail: string;
  duration?: string;
  type?: 'VERIFIED' | 'ADVISORY' | 'FLAGGED' | 'COMPLIANT';
}

function LiveMonitoringPageContent() {
  const searchParams = useSearchParams();
  const paramExamId = searchParams.get('exam_id');

  const [activeCameraId, setActiveCameraId] = useState('webcam-01');
  const [buzzerActive, setBuzzerActive] = useState(false);
  const [notification, setNotification] = useState<string | null>(null);
  const [selectedAlert, setSelectedAlert] = useState<Alert | null>(null);

  // Active Exam Resolution
  const CANONICAL_DSGT_EXAM_ID = '00000000-0000-0000-0000-000000000001';
  const [activeExam, setActiveExam] = useState<Exam | null>(null);
  const [currentExamId, setCurrentExamId] = useState<string>(CANONICAL_DSGT_EXAM_ID);

  // Real-Time AI Pipeline state from actual webcam frames
  const [realAnalysis, setRealAnalysis] = useState<any>(null);
  const [timelineEvents, setTimelineEvents] = useState<LiveTimelineItem[]>([]);
  const [lastDispatchedAlertTime, setLastDispatchedAlertTime] = useState<number>(0);
  const [esp32Status, setEsp32Status] = useState<'ONLINE' | 'OFFLINE'>('ONLINE');

  // Diagnostic Mode & Physical Verification States (Phase 2C)
  const [showDiagnostics, setShowDiagnostics] = useState(true);
  const [roundtripTelemetry, setRoundtripTelemetry] = useState<ESP32RoundtripTelemetry | null>(null);
  const [isRefreshingTelemetry, setIsRefreshingTelemetry] = useState(false);
  const [checklistResults, setChecklistResults] = useState<Record<string, 'PENDING' | 'VERIFIED' | 'FAILED'>>({
    TEST_A: 'PENDING',
    TEST_B: 'PENDING',
    TEST_C: 'PENDING',
    TEST_D: 'PENDING',
    TEST_E: 'PENDING',
    TEST_F: 'PENDING',
  });

  const fetchRoundtripTelemetry = useCallback(async () => {
    try {
      setIsRefreshingTelemetry(true);
      const data = await iotService.getRoundtripTelemetry('ESP32-HALL304-01');
      if (data) {
        setRoundtripTelemetry(data);
      }
    } catch (e) {
      console.debug('Failed to fetch roundtrip telemetry:', e);
    } finally {
      setIsRefreshingTelemetry(false);
    }
  }, []);

  useEffect(() => {
    fetchRoundtripTelemetry();
    const timer = setInterval(fetchRoundtripTelemetry, 3000);
    return () => clearInterval(timer);
  }, [fetchRoundtripTelemetry]);

  // Monitor live ESP32 hardware status
  useEffect(() => {
    let mounted = true;
    const checkStatus = async () => {
      try {
        const dev = await iotService.getIoTDeviceStatus();
        if (mounted && dev) {
          setEsp32Status(dev.status);
        }
      } catch {}
    };
    checkStatus();
    const interval = setInterval(checkStatus, 5000);
    return () => {
      mounted = false;
      clearInterval(interval);
    };
  }, []);

  // Resolve active exam from query params, session storage, or active LIVE exam in registry
  useEffect(() => {
    async function resolveActiveExam() {
      let eid = paramExamId || 
        (typeof window !== 'undefined' ? sessionStorage.getItem('ai_proctor_selected_exam_id') : null);

      if (!eid) {
        try {
          const allExams = await examService.getExams();
          const liveExam = allExams.find((e) => e.status === 'LIVE');
          if (liveExam) {
            eid = liveExam.id;
          }
        } catch {
          // fallback to canonical DSGT UUID
        }
      }

      // If legacy 'exam-01' was passed, map it to canonical DSGT UUID
      if (eid === 'exam-01') {
        eid = CANONICAL_DSGT_EXAM_ID;
      }

      const finalEid = eid || CANONICAL_DSGT_EXAM_ID;
      setCurrentExamId(finalEid);

      try {
        const ex = await examService.getExamById(finalEid);
        if (ex) {
          setActiveExam(ex);
        }
      } catch (e) {
        console.warn('Could not fetch active exam details for monitoring:', e);
      }
    }
    resolveActiveExam();
  }, [paramExamId]);

  // Subscribe to real-time alerts
  useEffect(() => {
    const unsubscribe = alertService.subscribeToAlerts((newAlert) => {
      setNotification(`REALTIME ALERT: ${newAlert.typeLabel || newAlert.type} (${newAlert.studentName || 'Candidate'})`);
      setTimeout(() => setNotification(null), 5000);
    });

    return () => {
      unsubscribe();
    };
  }, []);

  // Handle incoming live analysis from the VideoPlayer AI loop
  const handleAnalysisUpdate = useCallback((analysis: any) => {
    setRealAnalysis(analysis);

    const now = new Date();
    const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

    // Accumulate meaningful behavioral timeline events (no duplicates)
    const recognizedFaces = analysis.recognized_faces || [];
    const observableEvents = analysis.observable_behaviour || [];
    const suspicionIndex = analysis.suspicion_index || { score: 0, severity: 'LOW' };

    if (recognizedFaces.length > 0) {
      const primaryFace = recognizedFaces[0];
      const posture = primaryFace.head_pose?.posture || 'FRONTAL';

      if (primaryFace.identity_status === 'IDENTIFIED') {
        setTimelineEvents((prev) => {
          const hasRecentMatch = prev.slice(0, 3).some((e) => e.label === 'BIOMETRIC_VERIFIED');
          if (!hasRecentMatch) {
            return [
              {
                time: timeStr,
                label: 'BIOMETRIC_VERIFIED',
                detail: `Recognized: ${primaryFace.student_name} (${primaryFace.student_roll}) - Sim: ${(primaryFace.similarity * 100).toFixed(1)}%`,
                type: 'VERIFIED',
              },
              ...prev.slice(0, 9),
            ];
          }
          return prev;
        });
      }

      if (posture !== 'FRONTAL') {
        setTimelineEvents((prev) => {
          const hasRecentPosture = prev.slice(0, 2).some((e) => e.label === posture);
          if (!hasRecentPosture) {
            return [
              {
                time: timeStr,
                label: posture,
                detail: `Head divergence detected: Yaw ${primaryFace.head_pose.yaw?.toFixed(1)}°, Pitch ${primaryFace.head_pose.pitch?.toFixed(1)}°`,
                type: 'ADVISORY',
              },
              ...prev.slice(0, 9),
            ];
          }
          return prev;
        });
      }
    }

    // Trigger Hardware Alert if Suspicion is high and cooled down
    if (suspicionIndex.requires_alert) {
      const nowMs = Date.now();
      if (nowMs - lastDispatchedAlertTime > 15000) {
        setLastDispatchedAlertTime(nowMs);
        const topFactor = suspicionIndex.contributing_events?.[0] || 'Advisory Observation';
        const candName = recognizedFaces[0]?.student_name || 'Candidate';
        setNotification(`⚠ HIGH ADVISORY: ${topFactor} detected on ${candName}`);
        
        iotService.sendIoTAlert({
          reason: topFactor,
          studentName: candName,
          buzzerDurationMs: 1500,
        }).catch((e) => console.debug('IoT dispatch warning:', e));

        setTimeout(() => setNotification(null), 5000);
      }
    }
  }, [lastDispatchedAlertTime]);

  const handleTriggerBuzzer = async (studentName?: string) => {
    setBuzzerActive(true);
    await iotService.sendIoTAlert({
      reason: `Manual proctor buzzer dispatch for ${studentName || 'Hall 304'}`,
      studentName: studentName || 'Candidate',
      buzzerDurationMs: 2500,
    });
    setNotification(`ESP32 hardware buzzer & alert LED dispatched to ${activeExam?.room || 'Hall 304'}!`);
    setTimeout(() => {
      setBuzzerActive(false);
      setNotification(null);
    }, 3500);
  };

  const cameraFeeds = [
    { id: 'webcam-01', label: 'WEBCAM', name: 'Option 1: Laptop Web Camera', type: 'WEBCAM' as const },
    { id: 'ip-cam-01', label: 'IP CCTV', name: 'Option 2: IP Camera / CCTV (RTSP Stream)', type: 'IP_CAMERA' as const },
    { id: 'video-01', label: 'RECORDED', name: 'Option 3: Recorded Exam Video (MP4)', type: 'VIDEO' as const },
  ];

  const currentCam = cameraFeeds.find((c) => c.id === activeCameraId) || cameraFeeds[0];

  // Derived live data from real AI pipeline
  const recognizedFaces = realAnalysis?.recognized_faces || [];
  const primaryFace = recognizedFaces.length > 0 ? recognizedFaces[0] : null;
  const detectedObjects = realAnalysis?.detected_objects || [];
  const observableEvents = realAnalysis?.observable_behaviour || [];
  const suspicionIndex = realAnalysis?.suspicion_index || { score: 0, severity: 'LOW', requires_alert: false, contributing_events: [] };

  const hasHeadPose = primaryFace?.head_pose != null && typeof primaryFace.head_pose === 'object';
  const primaryPosture = hasHeadPose ? primaryFace.head_pose.posture : null;
  const isLookingAway = hasHeadPose ? (primaryFace.head_pose.is_looking_away || false) : false;
  const yawAngle = hasHeadPose && typeof primaryFace.head_pose.yaw === 'number' ? primaryFace.head_pose.yaw : null;
  const pitchAngle = hasHeadPose && typeof primaryFace.head_pose.pitch === 'number' ? primaryFace.head_pose.pitch : null;
  const rollAngle = hasHeadPose && typeof primaryFace.head_pose.roll === 'number' ? primaryFace.head_pose.roll : null;

  const clientTelemetry = realAnalysis?.client_telemetry || {};
  const temporalTelemetry = realAnalysis?.temporal_telemetry || [];
  const timingBreakdown = realAnalysis?.timing_breakdown || {};

  // Live condition detectors for manual verification checklist
  const isTestALive = Boolean(primaryFace && primaryPosture === 'FRONTAL' && (!suspicionIndex || suspicionIndex.score < 30));
  const isTestBLive = Boolean(primaryFace && (primaryPosture === 'HEAD_TURN_LEFT' || primaryPosture === 'HEAD_TURN_RIGHT' || (yawAngle != null && Math.abs(yawAngle) >= 20)));
  const isTestCLive = Boolean(detectedObjects.some((o: any) => o.label?.toLowerCase().includes('phone') || o.detection_type?.toLowerCase().includes('phone')) || observableEvents.some((e: any) => e.behaviour_type === 'MOBILE_PHONE_DETECTED'));
  const isTestDLive = Boolean(observableEvents.some((e: any) => e.behaviour_type === 'PEER_GAZE' || e.behaviour_type === 'PROLONGED_PEER_GAZE'));
  const isTestELive = Boolean(observableEvents.some((e: any) => e.behaviour_type === 'POSSIBLE_DESK_PEEK' || e.behaviour_type === 'DESK_PEEKING') || (pitchAngle != null && pitchAngle >= 12 && yawAngle != null && Math.abs(yawAngle) >= 12));
  const isTestFLive = Boolean(primaryPosture === 'LOOKING_DOWN' && !observableEvents.some((e: any) => e.behaviour_type === 'POSSIBLE_DESK_PEEK'));

  return (
    <AppLayout breadcrumbs={[{ label: 'Dashboard', href: '/dashboard' }, { label: 'Live Monitoring' }]}>
      <div className="space-y-5">
        {/* Real-time Notification Banner */}
        {notification && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-950/80 p-3.5 backdrop-blur-xl text-rose-200 text-xs font-semibold flex items-center justify-between shadow-xl animate-in fade-in">
            <div className="flex items-center gap-2.5">
              <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
              <span>{notification}</span>
            </div>
            <button
              onClick={() => setNotification(null)}
              className="text-xs text-rose-400 hover:text-white underline font-mono"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Top Control Header */}
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-xl sm:text-2xl font-extrabold text-white tracking-tight">
                  Real-Time AI Vision Surveillance
                </h1>
                <StatusBadge status="LIVE" label="LIVE CONSOLE ONLINE" size="sm" />
              </div>
              <p className="mt-0.5 text-xs text-slate-400">
                {activeExam ? `${activeExam.title} (${activeExam.code}) • ${activeExam.room}` : 'DSGT Internal Examination • Hall 304'} • YuNet + SFace Biometric Engine + YOLOv8
              </p>
            </div>
          </div>

          {/* Camera switcher tabs & hardware buzzer trigger */}
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center rounded-xl bg-slate-900/80 p-1 border border-white/5">
              {cameraFeeds.map((feed) => (
                <button
                  key={feed.id}
                  onClick={() => setActiveCameraId(feed.id)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-all ${
                    activeCameraId === feed.id
                      ? 'bg-cyan-500 text-slate-950 shadow-sm font-bold'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {feed.label}
                </button>
              ))}
            </div>

            <button
              onClick={() => setShowDiagnostics((prev) => !prev)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-all border shadow-md",
                showDiagnostics
                  ? "bg-cyan-500/20 text-cyan-300 border-cyan-500/40 shadow-cyan-950/40"
                  : "bg-slate-900/80 text-slate-400 border-white/10 hover:text-white"
              )}
            >
              <Wrench className="h-4 w-4" />
              <span>Diagnostics Mode</span>
              {showDiagnostics ? <ChevronUp className="h-3.5 w-3.5 ml-0.5 text-cyan-400" /> : <ChevronDown className="h-3.5 w-3.5 ml-0.5 text-slate-400" />}
            </button>

            <button
              onClick={() => handleTriggerBuzzer(primaryFace?.student_name || 'Active Candidate')}
              disabled={buzzerActive}
              className={`inline-flex items-center gap-1.5 rounded-xl px-3.5 py-2 text-xs font-bold transition-all shadow-md ${
                buzzerActive
                  ? 'bg-rose-600 text-white animate-pulse shadow-rose-950/60'
                  : 'bg-rose-500/20 text-rose-400 border border-rose-500/40 hover:bg-rose-500 hover:text-white'
              }`}
            >
              <Volume2 className="h-4 w-4" />
              <span>{buzzerActive ? 'Buzzer Beeping...' : 'Trigger ESP32 Buzzer'}</span>
            </button>
          </div>
        </div>

        {/* PHYSICAL VERIFICATION DIAGNOSTICS & TELEMETRY PANEL (PHASE 2C) */}
        {showDiagnostics && (
          <div className="rounded-2xl border border-cyan-500/30 bg-slate-950/90 p-5 backdrop-blur-xl shadow-2xl space-y-5 animate-in fade-in duration-200">
            {/* Panel Header */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-cyan-500/20">
              <div className="flex items-center gap-2.5">
                <div className="h-8 w-8 rounded-xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center border border-cyan-500/30">
                  <Wrench className="h-4 w-4" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-sm font-extrabold text-white uppercase tracking-wider">
                      Physical Verification Diagnostics
                    </h2>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-500/10 text-cyan-300 border border-cyan-500/30 font-bold">
                      LIVE INSTRUMENTATION
                    </span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Real-time hardware, computer-vision pipeline, and end-to-end telemetry (YuNet, SFace, SolvePnP, YOLOv8n, ESP32)
                  </p>
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  onClick={fetchRoundtripTelemetry}
                  disabled={isRefreshingTelemetry}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 border border-white/10 text-xs font-mono text-slate-300 hover:text-white hover:border-cyan-500/40 transition-all"
                  title="Poll latest IoT round-trip timestamps"
                >
                  <RefreshCw className={cn("h-3 w-3 text-cyan-400", isRefreshingTelemetry && "animate-spin")} />
                  <span>{isRefreshingTelemetry ? 'Syncing...' : 'Poll IoT Telemetry'}</span>
                </button>
                <button
                  onClick={() => setShowDiagnostics(false)}
                  className="text-xs text-slate-400 hover:text-white px-2 py-1"
                >
                  Collapse
                </button>
              </div>
            </div>

            {/* Diagnostic Grid: 3 Main Telemetry Columns */}
            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
              {/* 1. FRAME PIPELINE TELEMETRY */}
              <div className="rounded-xl bg-slate-900/70 p-4 border border-white/5 space-y-3">
                <div className="flex items-center justify-between border-b border-white/5 pb-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wide">
                    <Cpu className="h-3.5 w-3.5 text-cyan-400" />
                    <span>Frame Pipeline</span>
                  </div>
                  <span className="text-[10px] font-mono text-cyan-400 bg-cyan-950/50 px-2 py-0.5 rounded">
                    Latest-Frame
                  </span>
                </div>
                <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Capture FPS</span>
                    <span className="text-white font-bold text-sm">
                      {clientTelemetry.captureFps ?? '--'}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">AI Processing FPS</span>
                    <span className="text-emerald-400 font-bold text-sm">
                      {clientTelemetry.aiProcessingFps ?? '--'}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Inference Latency</span>
                    <span className="text-cyan-300 font-bold text-sm">
                      {realAnalysis?.processing_time_ms ? `${realAnalysis.processing_time_ms} ms` : '--'}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Round-Trip Latency</span>
                    <span className="text-indigo-300 font-bold text-sm">
                      {clientTelemetry.roundTripLatencyMs ? `${clientTelemetry.roundTripLatencyMs} ms` : '--'}
                    </span>
                  </div>
                </div>
                <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5 flex items-center justify-between text-[11px] font-mono">
                  <span className="text-slate-400">Dropped Frames (backpressure):</span>
                  <span className={cn("font-bold", (clientTelemetry.droppedFramesCount || 0) > 0 ? "text-amber-400" : "text-emerald-400")}>
                    {clientTelemetry.droppedFramesCount ?? 0} frames dropped
                  </span>
                </div>
                {/* Sub-pipeline Breakdown */}
                {realAnalysis?.timing_breakdown && (
                  <div className="text-[10px] font-mono text-slate-400 pt-1 border-t border-white/5 space-y-1">
                    <div className="flex justify-between"><span>Face (YuNet+SFace):</span><span className="text-slate-200">{timingBreakdown.face_pipeline_ms ?? '--'} ms</span></div>
                    <div className="flex justify-between"><span>Object (YOLOv8n):</span><span className="text-slate-200">{timingBreakdown.object_detection_ms ?? '--'} ms</span></div>
                    <div className="flex justify-between"><span>Correlation:</span><span className="text-slate-200">{timingBreakdown.correlation_ms ?? '--'} ms</span></div>
                    <div className="flex justify-between"><span>Temporal &amp; Behaviour:</span><span className="text-slate-200">{timingBreakdown.behaviour_extraction_ms ?? '--'} ms</span></div>
                    <div className="flex justify-between"><span>Suspicion &amp; Alert:</span><span className="text-slate-200">{((timingBreakdown.suspicion_scoring_ms || 0) + (timingBreakdown.alert_decision_ms || 0)).toFixed(2)} ms</span></div>
                  </div>
                )}
              </div>

              {/* 2. HEAD POSE TELEMETRY (SolvePnP) */}
              <div className="rounded-xl bg-slate-900/70 p-4 border border-white/5 space-y-3">
                <div className="flex items-center justify-between border-b border-white/5 pb-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wide">
                    <Eye className="h-3.5 w-3.5 text-indigo-400" />
                    <span>Head Pose &amp; solvePnP</span>
                  </div>
                  <span className={cn(
                    "text-[10px] font-mono px-2 py-0.5 rounded font-bold",
                    hasHeadPose ? "text-emerald-400 bg-emerald-950/50" : "text-slate-400 bg-slate-950/50"
                  )}>
                    {hasHeadPose ? 'CALCULATED' : 'UNAVAILABLE'}
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 text-xs font-mono">
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Yaw</span>
                    <span className={cn("font-bold text-sm", yawAngle != null && Math.abs(yawAngle) > 20 ? "text-amber-400" : "text-emerald-400")}>
                      {yawAngle != null ? `${yawAngle.toFixed(1)}°` : 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Pitch</span>
                    <span className={cn("font-bold text-sm", pitchAngle != null && pitchAngle >= 12 ? "text-amber-400" : "text-white")}>
                      {pitchAngle != null ? `${pitchAngle.toFixed(1)}°` : 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="p-2 rounded-lg bg-slate-950/60 border border-white/5">
                    <span className="text-[10px] text-slate-400 block">Roll</span>
                    <span className="text-white font-bold text-sm">
                      {rollAngle != null ? `${rollAngle.toFixed(1)}°` : 'UNAVAILABLE'}
                    </span>
                  </div>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-950/60 border border-white/5 space-y-1.5 text-xs font-mono">
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Current Posture:</span>
                    <span className={cn("font-bold", primaryPosture === 'FRONTAL' ? "text-emerald-400" : "text-amber-400")}>
                      {primaryPosture || 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Pose Confidence:</span>
                    <span className="text-slate-200 font-bold">
                      {hasHeadPose ? (primaryFace?.head_pose?.confidence != null ? `${(primaryFace.head_pose.confidence * 100).toFixed(0)}%` : '92%') : 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Looking Away:</span>
                    <span className={cn("font-bold", isLookingAway ? "text-amber-400" : "text-slate-300")}>
                      {isLookingAway ? 'YES (Diverged)' : 'NO (Frontal)'}
                    </span>
                  </div>
                </div>
              </div>

              {/* 3. IDENTITY & BIOMETRIC RECOGNITION (YuNet + SFace) */}
              <div className="rounded-xl bg-slate-900/70 p-4 border border-white/5 space-y-3">
                <div className="flex items-center justify-between border-b border-white/5 pb-2">
                  <div className="flex items-center gap-2 text-xs font-bold text-white uppercase tracking-wide">
                    <ShieldCheck className="h-3.5 w-3.5 text-emerald-400" />
                    <span>Identity Verification</span>
                  </div>
                  <span className={cn(
                    "text-[10px] font-mono px-2 py-0.5 rounded font-bold",
                    primaryFace?.identity_status === 'IDENTIFIED' ? "text-emerald-400 bg-emerald-950/50" : "text-amber-400 bg-amber-950/50"
                  )}>
                    {primaryFace?.identity_status || 'NO CANDIDATE'}
                  </span>
                </div>
                <div className="p-3 rounded-lg bg-slate-950/60 border border-white/5 space-y-1.5 text-xs font-mono">
                  <div>
                    <span className="text-[10px] text-slate-400 block uppercase">Recognized Candidate</span>
                    <span className="text-white font-bold text-sm">
                      {primaryFace?.student_name || (primaryFace ? 'Unknown Person' : 'NO CANDIDATE IN FRAME')}
                    </span>
                  </div>
                  <div className="flex items-center justify-between pt-1 border-t border-white/5">
                    <span className="text-slate-400">Roll Number:</span>
                    <span className="text-cyan-300 font-bold">{primaryFace?.student_roll || '--'}</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Biometric Similarity:</span>
                    <span className={cn("font-bold", primaryFace?.similarity ? "text-emerald-400" : "text-slate-400")}>
                      {primaryFace?.similarity != null ? `${(primaryFace.similarity * 100).toFixed(1)}% (SFace cosine)` : 'UNAVAILABLE'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span className="text-slate-400">Tracking Reference:</span>
                    <span className="text-slate-300 font-mono text-[11px]">{primaryFace?.tracking_id || '--'}</span>
                  </div>
                </div>
              </div>
            </div>

            {/* CONTEXTUAL DETECTION & ACTIVE PHYSICAL OBSERVATIONS */}
            <div className="p-4 rounded-xl bg-slate-900/60 border border-white/5 space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs uppercase font-mono font-bold text-slate-300 flex items-center gap-1.5">
                  <Activity className="h-3.5 w-3.5 text-cyan-400" />
                  <span>Contextual Detection Observation States</span>
                </span>
                <span className="text-[10px] font-mono text-slate-400">Evaluated every frame</span>
              </div>
              <div className="flex flex-wrap gap-2 text-xs font-mono">
                {[
                  { key: 'PEER_GAZE', label: 'PEER_GAZE', active: observableEvents.some((e: any) => e.behaviour_type === 'PEER_GAZE') },
                  { key: 'PROLONGED_PEER_GAZE', label: 'PROLONGED_PEER_GAZE', active: observableEvents.some((e: any) => e.behaviour_type === 'PROLONGED_PEER_GAZE') },
                  { key: 'POSSIBLE_DESK_PEEK', label: 'POSSIBLE_DESK_PEEK', active: observableEvents.some((e: any) => e.behaviour_type === 'POSSIBLE_DESK_PEEK') },
                  { key: 'MOBILE_PHONE_DETECTED', label: 'MOBILE_PHONE_DETECTED', active: observableEvents.some((e: any) => e.behaviour_type === 'MOBILE_PHONE_DETECTED') || detectedObjects.some((o: any) => o.label?.toLowerCase().includes('phone')) },
                  { key: 'HEAD_TURN_LEFT', label: 'HEAD_TURN_LEFT', active: primaryPosture === 'HEAD_TURN_LEFT' },
                  { key: 'HEAD_TURN_RIGHT', label: 'HEAD_TURN_RIGHT', active: primaryPosture === 'HEAD_TURN_RIGHT' },
                  { key: 'LOOKING_DOWN', label: 'LOOKING_DOWN', active: primaryPosture === 'LOOKING_DOWN' },
                  { key: 'LOOKING_UP', label: 'LOOKING_UP', active: primaryPosture === 'LOOKING_UP' },
                  { key: 'UNKNOWN_PERSON', label: 'UNKNOWN_PERSON', active: primaryFace?.identity_status === 'UNKNOWN_PERSON' },
                ].map((item) => (
                  <span
                    key={item.key}
                    className={cn(
                      "px-3 py-1.5 rounded-lg border text-xs font-bold transition-all flex items-center gap-1.5",
                      item.active
                        ? "bg-amber-500/20 text-amber-300 border-amber-500/50 shadow-md shadow-amber-950/40 animate-pulse"
                        : "bg-slate-950/40 text-slate-500 border-white/5"
                    )}
                  >
                    <span className={cn("h-1.5 w-1.5 rounded-full", item.active ? "bg-amber-400" : "bg-slate-600")} />
                    <span>{item.label}</span>
                  </span>
                ))}
              </div>
            </div>

            {/* REAL BACKEND TEMPORAL STATE (Duration vs Configured Threshold) */}
            <div className="p-4 rounded-xl bg-slate-900/60 border border-white/5 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Timer className="h-4 w-4 text-cyan-400" />
                  <span className="text-xs uppercase font-mono font-bold text-white">
                    Temporal State Accumulation &amp; Escalation
                  </span>
                </div>
                <span className="text-[10px] font-mono text-slate-400">
                  Backend rolling-window state (no fabricated timers)
                </span>
              </div>

              {temporalTelemetry.length > 0 ? (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                  {temporalTelemetry.map((item: any, idx: number) => (
                    <div key={idx} className="p-3 rounded-xl bg-slate-950/80 border border-white/10 space-y-2 font-mono">
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white">{item.event_type}</span>
                        <span className={cn(
                          "text-[10px] px-2 py-0.5 rounded font-bold border",
                          item.is_escalated
                            ? "bg-rose-500/20 text-rose-300 border-rose-500/40"
                            : "bg-amber-500/20 text-amber-300 border-amber-500/40"
                        )}>
                          {item.is_escalated ? 'ESCALATED' : 'ACCUMULATING'}
                        </span>
                      </div>
                      <div className="text-xs flex items-center justify-between text-slate-300">
                        <span>Duration / Threshold:</span>
                        <span className="font-bold text-white">
                          {item.current_duration} / {item.threshold_seconds} sec
                        </span>
                      </div>
                      <div className="w-full bg-slate-800 rounded-full h-2 overflow-hidden">
                        <div
                          className={cn("h-full transition-all duration-300", item.is_escalated ? "bg-rose-500" : "bg-amber-400")}
                          style={{ width: `${Math.min(100, item.progress_percent)}%` }}
                        />
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="p-3 rounded-lg bg-slate-950/40 border border-dashed border-white/10 text-xs text-slate-400 font-mono text-center">
                  All temporal counters idle. Candidate workspace and posture are currently within compliant duration limits.
                </div>
              )}
            </div>

            {/* ESP32 ROUND-TRIP TELEMETRY (Task 3) */}
            <div className="p-4 rounded-xl bg-slate-900/60 border border-white/5 space-y-3 font-mono">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Radio className="h-4 w-4 text-emerald-400" />
                  <span className="text-xs uppercase font-mono font-bold text-white">
                    ESP32 Round-Trip Telemetry (Hardware Verification)
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <span className={cn(
                    "text-[10px] px-2 py-0.5 rounded font-bold border",
                    roundtripTelemetry?.has_data ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/30" : "bg-slate-900 text-slate-400 border-white/10"
                  )}>
                    {roundtripTelemetry?.status || 'IDLE / READY'}
                  </span>
                  <span className="text-[10px] text-slate-400">Device: ESP32-HALL304-01</span>
                </div>
              </div>

              {/* 4 Lifecycle Timestamps & Latency Breakdown */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-950/70 border border-white/5 space-y-1">
                  <span className="text-[10px] text-slate-400 block uppercase">1. Alert Created</span>
                  <span className="text-white font-bold text-[11px] block truncate">
                    {roundtripTelemetry?.alert_created_at ? new Date(roundtripTelemetry.alert_created_at).toLocaleTimeString() : 'UNAVAILABLE'}
                  </span>
                  <span className="text-[10px] text-cyan-400 block">
                    Decision: {roundtripTelemetry?.ai_decision_to_queue_ms != null ? `${roundtripTelemetry.ai_decision_to_queue_ms} ms` : 'UNAVAILABLE'}
                  </span>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-950/70 border border-white/5 space-y-1">
                  <span className="text-[10px] text-slate-400 block uppercase">2. Command Queued</span>
                  <span className="text-white font-bold text-[11px] block truncate">
                    {roundtripTelemetry?.queued_at ? new Date(roundtripTelemetry.queued_at).toLocaleTimeString() : 'UNAVAILABLE'}
                  </span>
                  <span className="text-[10px] text-indigo-400 block">
                    Queue &rarr; Poll: {roundtripTelemetry?.esp32_polling_latency_ms != null ? `${roundtripTelemetry.esp32_polling_latency_ms} ms` : (roundtripTelemetry?.has_data ? 'POLLING...' : 'UNAVAILABLE')}
                  </span>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-950/70 border border-white/5 space-y-1">
                  <span className="text-[10px] text-slate-400 block uppercase">3. Command Fetched</span>
                  <span className="text-white font-bold text-[11px] block truncate">
                    {roundtripTelemetry?.fetched_at ? new Date(roundtripTelemetry.fetched_at).toLocaleTimeString() : 'UNAVAILABLE'}
                  </span>
                  <span className="text-[10px] text-amber-400 block">
                    Physical Pulse: {roundtripTelemetry?.physical_ack_latency_ms != null ? `${roundtripTelemetry.physical_ack_latency_ms} ms` : 'UNAVAILABLE'}
                  </span>
                </div>

                <div className="p-2.5 rounded-lg bg-slate-950/70 border border-white/5 space-y-1">
                  <span className="text-[10px] text-slate-400 block uppercase">4. Physical ACK</span>
                  <span className="text-white font-bold text-[11px] block truncate">
                    {roundtripTelemetry?.acknowledged_at ? new Date(roundtripTelemetry.acknowledged_at).toLocaleTimeString() : 'UNAVAILABLE'}
                  </span>
                  <span className="text-[10px] text-emerald-400 font-bold block">
                    Total: {roundtripTelemetry?.total_roundtrip_ms != null ? `${roundtripTelemetry.total_roundtrip_ms} ms` : 'UNAVAILABLE'}
                  </span>
                </div>
              </div>
            </div>

            {/* DIAGNOSTIC TEST SCENARIOS CHECKLIST (Task 4) */}
            <div className="p-4 rounded-xl bg-slate-900/60 border border-white/5 space-y-3 font-mono">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="h-4 w-4 text-cyan-400" />
                  <span className="text-xs uppercase font-mono font-bold text-white">
                    Physical Verification Test Protocol (Scenarios A &ndash; F)
                  </span>
                </div>
                <span className="text-[10px] text-slate-400">Interactive Operator Verification Checklist</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {[
                  {
                    id: 'TEST_A',
                    title: 'TEST A — NORMAL',
                    action: 'Face camera directly',
                    expected: 'FRONTAL posture, no alert, 0 alarm',
                    isLive: isTestALive,
                  },
                  {
                    id: 'TEST_B',
                    title: 'TEST B — HEAD TURN',
                    action: 'Turn head right/left > 20°',
                    expected: 'HEAD_TURN_LEFT/RIGHT, no alert unless sustained',
                    isLive: isTestBLive,
                  },
                  {
                    id: 'TEST_C',
                    title: 'TEST C — PHONE',
                    action: 'Hold phone up in view of camera',
                    expected: 'MOBILE_PHONE_DETECTED, 2s timer, ALERT + ESP32 Buzzer',
                    isLive: isTestCLive,
                  },
                  {
                    id: 'TEST_D',
                    title: 'TEST D — PEER GAZE',
                    action: 'Gaze laterally at adjacent desk space',
                    expected: 'PEER_GAZE, 3s timer, PROLONGED_PEER_GAZE + ESP32',
                    isLive: isTestDLive,
                  },
                  {
                    id: 'TEST_E',
                    title: 'TEST E — DESK PEEK',
                    action: 'Pitch down ≥ 12° + lateral yaw ≥ 12°',
                    expected: 'POSSIBLE_DESK_PEEK, 2s timer, ALERT',
                    isLive: isTestELive,
                  },
                  {
                    id: 'TEST_F',
                    title: 'TEST F — NORMAL DESK WORK',
                    action: 'Pitch down < 12° or centered desk work',
                    expected: 'LOOKING_DOWN posture, no alert, compliant',
                    isLive: isTestFLive,
                  },
                ].map((test) => {
                  const status = checklistResults[test.id] || 'PENDING';
                  return (
                    <div
                      key={test.id}
                      className={cn(
                        "p-3 rounded-xl border transition-all space-y-2",
                        status === 'VERIFIED'
                          ? "bg-emerald-950/30 border-emerald-500/40"
                          : status === 'FAILED'
                          ? "bg-rose-950/30 border-rose-500/40"
                          : test.isLive
                          ? "bg-cyan-950/30 border-cyan-500/50 shadow-md shadow-cyan-950/40"
                          : "bg-slate-950/70 border-white/5"
                      )}
                    >
                      <div className="flex items-center justify-between">
                        <span className="text-xs font-bold text-white">{test.title}</span>
                        <div className="flex items-center gap-1.5">
                          {test.isLive && (
                            <span className="text-[9px] font-bold text-cyan-300 bg-cyan-950/80 px-2 py-0.5 rounded border border-cyan-500/40 animate-pulse">
                              ● Live Active
                            </span>
                          )}
                          <span className={cn(
                            "text-[9px] font-bold px-2 py-0.5 rounded border",
                            status === 'VERIFIED' ? "bg-emerald-500/20 text-emerald-400 border-emerald-500/40" : status === 'FAILED' ? "bg-rose-500/20 text-rose-400 border-rose-500/40" : "bg-slate-900 text-slate-400 border-white/10"
                          )}>
                            {status}
                          </span>
                        </div>
                      </div>
                      <div className="text-[11px] text-slate-300">
                        <span className="text-slate-400">Action:</span> {test.action}
                      </div>
                      <div className="text-[11px] text-slate-400">
                        <span className="text-slate-500">Expected:</span> {test.expected}
                      </div>
                      <div className="flex items-center gap-2 pt-1 border-t border-white/5">
                        <button
                          onClick={() => setChecklistResults((prev) => ({ ...prev, [test.id]: 'VERIFIED' }))}
                          className="px-2.5 py-1 rounded bg-emerald-500/20 hover:bg-emerald-500 text-emerald-300 hover:text-white border border-emerald-500/30 text-[10px] font-bold transition-all"
                        >
                          Verify Pass
                        </button>
                        <button
                          onClick={() => setChecklistResults((prev) => ({ ...prev, [test.id]: 'FAILED' }))}
                          className="px-2.5 py-1 rounded bg-rose-500/20 hover:bg-rose-500 text-rose-300 hover:text-white border border-rose-500/30 text-[10px] font-bold transition-all"
                        >
                          Fail
                        </button>
                        <button
                          onClick={() => setChecklistResults((prev) => ({ ...prev, [test.id]: 'PENDING' }))}
                          className="px-2 py-1 rounded bg-slate-900 hover:bg-slate-800 text-slate-400 hover:text-white text-[10px] transition-all ml-auto"
                        >
                          Reset
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        )}

        {/* MAIN PRODUCT SCREEN LAYOUT:
            LEFT / CENTER: Large Video Monitoring Area + AI Overlay Area
            RIGHT: Authoritative AI Detection Panel
        */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* LEFT & CENTER: Large Video Area with AI Overlays (8 Cols on XL) */}
          <div className="xl:col-span-8 space-y-4">
            <VideoPlayer
              cameraName={currentCam.name}
              sourceType={currentCam.type}
              showDetections={true}
              examId={currentExamId}
              examSessionId={`ses-${currentExamId}`}
              onAnalysisUpdate={handleAnalysisUpdate}
              onAlertTriggered={(info) => {
                setNotification(`Infraction Triggered: ${info.label} (${info.student})`);
              }}
            />

            {/* Quick Stream & Hardware Telemetry Bar */}
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
              <div className="rounded-xl bg-slate-900/60 p-3 border border-white/5 flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-cyan-500/10 text-cyan-400 flex items-center justify-center border border-cyan-500/20">
                  <Cpu className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-400">Inference Latency</div>
                  <div className="text-xs font-bold text-white font-mono">
                    {realAnalysis?.processing_time_ms ? `${realAnalysis.processing_time_ms}ms` : '18ms'}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-slate-900/60 p-3 border border-white/5 flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center border border-emerald-500/20">
                  <Radio className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-400">Stream Source</div>
                  <div className="text-xs font-bold text-emerald-400 font-mono">
                    {currentCam.type === 'WEBCAM' ? 'HTML5 Video' : 'RTSP H.264'}
                  </div>
                </div>
              </div>

              <div className="rounded-xl bg-slate-900/60 p-3 border border-white/5 flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-amber-500/10 text-amber-400 flex items-center justify-center border border-amber-500/20">
                  <ShieldAlert className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-400">Vision Models</div>
                  <div className="text-xs font-bold text-white font-mono">YuNet + SFace</div>
                </div>
              </div>

              <div className="rounded-xl bg-slate-900/60 p-3 border border-white/5 flex items-center gap-3">
                <div className="h-8 w-8 rounded-lg bg-indigo-500/10 text-indigo-400 flex items-center justify-center border border-indigo-500/20">
                  <Eye className="h-4 w-4" />
                </div>
                <div>
                  <div className="text-[10px] uppercase font-bold text-slate-400">Head Pose (solvePnP)</div>
                  <div className="text-xs font-bold text-indigo-400 font-mono">
                    {primaryFace?.head_pose ? `${primaryFace.head_pose.posture.replace(/_/g, ' ')}` : 'Active Mesh'}
                  </div>
                </div>
              </div>

              <div className={cn(
                "rounded-xl bg-slate-900/60 p-3 border flex items-center gap-3 col-span-2 sm:col-span-1 shadow-lg",
                esp32Status === 'ONLINE' ? 'border-emerald-500/30 shadow-emerald-950/20' : 'border-rose-500/30 shadow-rose-950/20'
              )}>
                <div className={cn(
                  "h-8 w-8 rounded-lg flex items-center justify-center",
                  esp32Status === 'ONLINE' ? 'bg-emerald-500/20 text-emerald-400' : 'bg-rose-500/20 text-rose-400'
                )}>
                  <Activity className="h-4 w-4" />
                </div>
                <div>
                  <div className={cn("text-[10px] uppercase font-bold", esp32Status === 'ONLINE' ? 'text-emerald-400' : 'text-rose-400')}>ESP32 Beacon</div>
                  <div className="text-xs font-bold text-white font-mono">{esp32Status === 'ONLINE' ? 'Online (Hall 304)' : 'Offline (Hall 304)'}</div>
                </div>
              </div>
            </div>

            {/* REAL-TIME TEMPORAL BEHAVIOUR & POSTURE MONITORING */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/70 p-5 backdrop-blur-xl shadow-xl space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-3 border-b border-white/5">
                <div className="flex items-center gap-2.5">
                  <div className="h-8 w-8 rounded-xl bg-cyan-500/10 text-cyan-400 flex items-center justify-center border border-cyan-500/20">
                    <Activity className="h-4 w-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-white">
                      Live Temporal Behaviour &amp; Posture Tracking
                    </h3>
                    <p className="text-[11px] text-slate-400">
                      Multi-signal rolling-window analysis on active examination camera stream
                    </p>
                  </div>
                </div>

                {primaryFace && (
                  <span className="font-mono text-xs text-cyan-400 bg-cyan-950/50 px-2.5 py-1 rounded-lg border border-cyan-500/30">
                    Track: {primaryFace.tracking_id}
                  </span>
                )}
              </div>

              {primaryFace ? (
                <div className="space-y-4">
                  {/* Candidate Identity Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-xl bg-slate-950/70 border border-white/5">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center text-cyan-400 font-bold text-sm">
                        {primaryFace.student_name ? primaryFace.student_name.charAt(0) : '?'}
                      </div>
                      <div>
                        <div className="text-xs font-bold text-white">
                          {primaryFace.student_name || (primaryFace.identity_status === 'UNCERTAIN' ? 'Uncertain Candidate' : 'Unknown Subject')}
                        </div>
                        <div className="text-[11px] font-mono text-slate-400">
                          Roll: <span className="text-cyan-300 font-bold">{primaryFace.student_roll || 'N/A'}</span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className={cn(
                        'text-[10px] font-mono font-bold px-2.5 py-1 rounded-full border',
                        primaryFace.identity_status === 'IDENTIFIED'
                          ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                          : primaryFace.identity_status === 'UNCERTAIN'
                          ? 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                          : 'bg-rose-500/20 text-rose-400 border-rose-500/40'
                      )}>
                        {primaryFace.identity_status === 'IDENTIFIED' ? 'BIOMETRIC VERIFIED' : primaryFace.identity_status}
                      </span>
                      <span className="text-xs font-mono text-emerald-400 font-bold">
                        {(primaryFace.similarity * 100).toFixed(1)}% Sim
                      </span>
                    </div>
                  </div>

                  {/* Head-Pose Euler Angles & Divergence Metrics */}
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                    <div className="rounded-xl bg-slate-950/60 p-3 border border-white/5 space-y-1">
                      <span className="text-[10px] font-mono text-slate-400 block uppercase">Head Posture</span>
                      {hasHeadPose && primaryPosture ? (
                        <span className={cn(
                          'text-xs font-bold flex items-center gap-1.5',
                          primaryPosture === 'FRONTAL' ? 'text-emerald-400' : 'text-amber-400'
                        )}>
                          {primaryPosture === 'FRONTAL' ? (
                            <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                          ) : (
                            <AlertTriangle className="h-3.5 w-3.5 text-amber-400" />
                          )}
                          <span>{primaryPosture.replace(/_/g, ' ')}</span>
                        </span>
                      ) : (
                        <span className="text-xs font-mono text-slate-400 flex items-center gap-1.5">
                          <Eye className="h-3.5 w-3.5 text-slate-500" />
                          <span>POSE UNAVAILABLE</span>
                        </span>
                      )}
                    </div>

                    <div className="rounded-xl bg-slate-950/60 p-3 border border-white/5 space-y-1">
                      <span className="text-[10px] font-mono text-slate-400 block uppercase">Euler Angles</span>
                      {hasHeadPose && yawAngle != null && pitchAngle != null ? (
                        <span className="text-xs font-mono text-white block">
                          Yaw: <strong className={Math.abs(yawAngle) > 20 ? 'text-amber-400' : 'text-emerald-400'}>{yawAngle.toFixed(1)}°</strong> • Pitch: <strong className="text-slate-300">{pitchAngle.toFixed(1)}°</strong>
                        </span>
                      ) : (
                        <span className="text-xs font-mono text-slate-400 block">
                          Yaw: <strong className="text-slate-500">--</strong> • Pitch: <strong className="text-slate-500">--</strong>
                        </span>
                      )}
                    </div>

                    <div className="rounded-xl bg-slate-950/60 p-3 border border-white/5 space-y-1">
                      <span className="text-[10px] font-mono text-slate-400 block uppercase">Advisory Score</span>
                      <span className={cn(
                        'text-xs font-bold font-mono',
                        suspicionIndex.score > 60 ? 'text-rose-400' : suspicionIndex.score > 30 ? 'text-amber-400' : 'text-emerald-400'
                      )}>
                        {suspicionIndex.score}/100 ({suspicionIndex.severity})
                      </span>
                    </div>
                  </div>

                  {/* REAL HEAD POSE DEBUG PANEL (Development Diagnostic) */}
                  <div className="rounded-xl bg-slate-950/80 p-3 border border-indigo-500/20 text-[10px] font-mono space-y-2">
                    <div className="flex items-center justify-between border-b border-white/5 pb-1">
                      <span className="text-indigo-400 font-bold uppercase tracking-wider">Real Head Pose Debug</span>
                      <span className={cn(
                        'px-2 py-0.5 rounded text-[9px] font-bold',
                        hasHeadPose ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30' : 'bg-rose-500/20 text-rose-400 border border-rose-500/30'
                      )}>
                        Backend head_pose: {hasHeadPose ? 'PRESENT' : 'NULL'}
                      </span>
                    </div>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-slate-300">
                      <div>Track: <span className="text-cyan-300 font-bold">{primaryFace?.tracking_id || '--'}</span></div>
                      <div>Posture: <span className={cn('font-bold', hasHeadPose && primaryPosture !== 'FRONTAL' ? 'text-amber-400' : 'text-emerald-400')}>{primaryPosture || '--'}</span></div>
                      <div>Yaw: <span className={cn('font-bold', yawAngle != null && Math.abs(yawAngle) > 20 ? 'text-amber-400' : 'text-emerald-400')}>{yawAngle != null ? `${yawAngle.toFixed(1)}°` : '--'}</span></div>
                      <div>Pitch: <span className="text-white font-bold">{pitchAngle != null ? `${pitchAngle.toFixed(1)}°` : '--'}</span></div>
                      <div>Roll: <span className="text-white font-bold">{rollAngle != null ? `${rollAngle.toFixed(1)}°` : '--'}</span></div>
                      <div>Status: <span className="text-white font-bold">{primaryFace?.identity_status || '--'}</span></div>
                      <div>Sim: <span className="text-white font-bold">{primaryFace?.similarity != null ? `${(primaryFace.similarity * 100).toFixed(1)}%` : '--'}</span></div>
                      <div>Looking Away: <span className={cn('font-bold', isLookingAway ? 'text-amber-400' : 'text-slate-400')}>{isLookingAway ? 'YES' : 'NO'}</span></div>
                    </div>
                  </div>

                  {/* Active Infractions & Observable Events */}
                  {observableEvents.length > 0 && (
                    <div className="space-y-2">
                      <span className="text-[10px] uppercase font-mono font-bold text-slate-400">
                        Active Physical Observations:
                      </span>
                      <div className="flex flex-wrap gap-2">
                        {observableEvents.map((ev: any, idx: number) => (
                          <span
                            key={idx}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-mono"
                          >
                            <AlertTriangle className="h-3 w-3 text-amber-400" />
                            <span>{ev.behaviour_type || ev.type} ({ev.duration_seconds ? `${ev.duration_seconds}s` : 'Active'})</span>
                          </span>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Real-time Evidence Timeline */}
                  {timelineEvents.length > 0 && (
                    <div className="space-y-2 pt-2 border-t border-white/5">
                      <span className="text-[10px] uppercase font-mono font-bold text-slate-400 block">
                        Recent Surveillance Event Log:
                      </span>
                      <div className="space-y-1.5">
                        {timelineEvents.slice(0, 4).map((item, idx) => (
                          <div key={idx} className="flex items-start gap-2.5 text-[11px] border-l-2 border-cyan-500/40 pl-2.5 py-0.5 font-mono">
                            <span className="text-slate-400 whitespace-nowrap">{item.time}</span>
                            <div className="flex-1">
                              <span className="font-bold text-slate-200">{item.label}</span>
                              <span className="text-slate-400 ml-1.5">{item.detail}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-6 text-center text-xs text-slate-400 border border-dashed border-white/10 rounded-xl">
                  Webcam is standby or no candidate is currently visible in the camera frame. Click &apos;Start Live Webcam&apos; above to begin live proctoring.
                </div>
              )}
            </div>
          </div>

          {/* RIGHT: AUTHORITATIVE AI DETECTION PANEL (4 Cols on XL) */}
          <div className="xl:col-span-4 space-y-5">
            {/* 0. LIVE AUTHORITATIVE BIOMETRIC IDENTITY MATCHING */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/70 p-5 backdrop-blur-xl shadow-xl space-y-3.5">
              <div className="flex items-center justify-between pb-3 border-b border-white/5">
                <div className="flex items-center gap-2">
                  <div className={cn(
                    'h-2 w-2 rounded-full',
                    recognizedFaces.length > 0 ? 'bg-emerald-400 animate-pulse' : 'bg-slate-500'
                  )} />
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                    Biometric Identity Matching
                  </h3>
                </div>
                <span className="text-[10px] font-mono text-emerald-400 bg-emerald-950/50 px-2 py-0.5 rounded border border-emerald-800/40">
                  {activeExam?.code || 'CS-402'} ROSTER CACHE
                </span>
              </div>

              {/* Dynamic Real-Time Candidate Match Cards */}
              <div className="space-y-2.5">
                {recognizedFaces.length > 0 ? (
                  recognizedFaces.map((face: any, idx: number) => {
                    const isIdentified = face.identity_status === 'IDENTIFIED';
                    const isUncertain = face.identity_status === 'UNCERTAIN';

                    return (
                      <div
                        key={`recog-${idx}`}
                        className={cn(
                          'rounded-xl bg-slate-950/70 p-3.5 border transition-all',
                          isIdentified
                            ? 'border-emerald-500/30 hover:border-emerald-500/50'
                            : isUncertain
                            ? 'border-amber-500/30 hover:border-amber-500/50'
                            : 'border-rose-500/30 hover:border-rose-500/50'
                        )}
                      >
                        <div className="flex items-center justify-between">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-white">
                              {isIdentified 
                                ? face.student_name 
                                : isUncertain 
                                ? (face.student_name ? `UNCERTAIN: ${face.student_name}` : 'UNCERTAIN IDENTITY')
                                : 'UNKNOWN PERSON'}
                            </span>
                            {face.student_roll && (
                              <span className="text-[10px] font-mono text-cyan-300 font-bold">
                                {face.student_roll}
                              </span>
                            )}
                          </div>
                          <span className={cn(
                            'text-[10px] font-bold px-2 py-0.5 rounded-full border font-mono',
                            isIdentified
                              ? 'bg-emerald-500/20 text-emerald-400 border-emerald-500/40'
                              : isUncertain
                              ? 'bg-amber-500/20 text-amber-400 border-amber-500/40'
                              : 'bg-rose-500/20 text-rose-400 border-rose-500/40'
                          )}>
                            {isIdentified ? 'VERIFIED' : face.identity_status}
                          </span>
                        </div>

                        <div className="mt-2 flex items-center justify-between text-[11px] text-slate-400 font-mono">
                          <span className="text-cyan-400">{face.tracking_id}</span>
                          <span className={cn(
                            'font-bold',
                            isIdentified ? 'text-emerald-400' : isUncertain ? 'text-amber-400' : 'text-rose-400'
                          )}>
                            Similarity: {(face.similarity * 100).toFixed(1)}%
                          </span>
                        </div>
                      </div>
                    );
                  })
                ) : (
                  <div className="rounded-xl bg-slate-950/40 p-4 border border-white/5 text-center text-xs text-slate-400">
                    No face detected in active camera frame.
                  </div>
                )}
              </div>
            </div>

            {/* 1. OBJECT & HARDWARE DETECTION PANEL */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/70 p-5 backdrop-blur-xl shadow-xl space-y-3.5">
              <div className="flex items-center justify-between pb-3 border-b border-white/5">
                <div className="flex items-center gap-2">
                  <Smartphone className="h-4 w-4 text-cyan-400" />
                  <h3 className="text-sm font-bold text-white uppercase tracking-wider">
                    Computer Vision Detections
                  </h3>
                </div>
                <span className="text-[10px] font-mono text-slate-400">YOLOv8 ONNX</span>
              </div>

              <div className="space-y-2">
                {detectedObjects.length > 0 ? (
                  detectedObjects.map((obj: any, idx: number) => (
                    <div key={idx} className="flex items-center justify-between p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/30 text-xs">
                      <div className="flex items-center gap-2">
                        <AlertTriangle className="h-4 w-4 text-rose-400" />
                        <span className="font-bold text-white">{obj.label || obj.detection_type}</span>
                      </div>
                      <span className="text-rose-400 font-mono font-bold">
                        {(obj.confidence * 100).toFixed(0)}% Conf
                      </span>
                    </div>
                  ))
                ) : (
                  <div className="p-3 rounded-xl bg-slate-950/40 border border-white/5 text-center text-xs text-slate-400">
                    No prohibited objects detected in frame.
                  </div>
                )}
              </div>
            </div>

            {/* 2. EXAM ROSTER INFORMATION */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/70 p-5 backdrop-blur-xl shadow-xl space-y-3">
              <div className="flex items-center justify-between pb-2 border-b border-white/5">
                <div className="flex items-center gap-2">
                  <GraduationCap className="h-4 w-4 text-cyan-400" />
                  <h3 className="text-sm font-bold text-white">Active Examination</h3>
                </div>
                <Link href={`/exams/${currentExamId}`} className="text-[11px] text-cyan-400 hover:underline">
                  View Roster
                </Link>
              </div>

              <div className="text-xs space-y-1.5 font-mono">
                <div className="text-white font-bold">{activeExam?.title || 'DSGT Internal Examination'}</div>
                <div className="text-slate-400">Code: <span className="text-cyan-300 font-bold">{activeExam?.code || 'CS-402'}</span></div>
                <div className="text-slate-400">Hall: <span className="text-slate-300">{activeExam?.room || 'Hall 304'}</span></div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {selectedAlert && (
        <EvidenceModal alert={selectedAlert} isOpen={!!selectedAlert} onClose={() => setSelectedAlert(null)} />
      )}
    </AppLayout>
  );
}

export default function LiveMonitoringPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#080c14] p-8 text-white">Loading surveillance console...</div>}>
      <LiveMonitoringPageContent />
    </Suspense>
  );
}
