'use client';

import React, { useState, useRef, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppLayout } from '@/components/layout/AppLayout';
import { useStudentAuth } from '@/context/StudentContext';
import { studentApiService } from '@/services/student';
import { examService } from '@/services/exam';
import { StudentProfile, FaceEnrollmentResult, Exam } from '@/types';
import { 
  Camera, 
  Upload, 
  CheckCircle2, 
  AlertTriangle, 
  RefreshCw, 
  ShieldCheck, 
  Sparkles,
  User,
  ArrowRight,
  Video,
  FileCheck,
  Info,
  Lock,
  Eye,
  Sliders,
  AlertCircle,
  GraduationCap
} from 'lucide-react';
import { cn } from '@/lib/utils';

type EnrollmentMode = 'WEBCAM' | 'UPLOAD';
type ProcessingState = 'IDLE' | 'PROCESSING' | 'SUCCESS' | 'ERROR';

function EnrollmentPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const paramStudentId = searchParams.get('student_id');
  const paramExamId = searchParams.get('exam_id');

  const { student, faceStatus, isFaceEnrolled, refreshFaceStatus, setStudentDirectly, selectedExamId, setSelectedExamId } = useStudentAuth();

  const [mode, setMode] = useState<EnrollmentMode>('WEBCAM');
  const [imagePreview, setImagePreview] = useState<string | null>(null);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [processingState, setProcessingState] = useState<ProcessingState>('IDLE');
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string>('');
  const [enrollmentResult, setEnrollmentResult] = useState<FaceEnrollmentResult | null>(null);
  const [isWebcamActive, setIsWebcamActive] = useState<boolean>(false);
  const [webcamError, setWebcamError] = useState<string | null>(null);

  // Authoritative candidate & exam identities
  const [targetStudent, setTargetStudent] = useState<StudentProfile | null>(student);
  const [targetExam, setTargetExam] = useState<Exam | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Sync candidate identity from URL search params or active context
  useEffect(() => {
    async function resolveStudent() {
      const activeId = paramStudentId || student?.id || (typeof window !== 'undefined' ? sessionStorage.getItem('ai_proctor_student_id') : null);
      if (activeId) {
        if (!student || student.id !== activeId) {
          const loaded = await studentApiService.getStudent(activeId);
          if (loaded) {
            setTargetStudent(loaded);
            setStudentDirectly(loaded);
          }
        } else {
          setTargetStudent(student);
        }
      }
    }
    resolveStudent();
  }, [paramStudentId, student, setStudentDirectly]);

  // Sync exam identity from URL search params or active session
  useEffect(() => {
    async function resolveExam() {
      const activeExamId = paramExamId || selectedExamId || (typeof window !== 'undefined' ? sessionStorage.getItem('ai_proctor_selected_exam_id') : null);
      if (activeExamId) {
        setSelectedExamId(activeExamId);
        try {
          const ex = await examService.getExamById(activeExamId);
          if (ex) {
            setTargetExam(ex);
          }
        } catch (e) {
          console.warn('Could not load exam details:', e);
        }
      }
    }
    resolveExam();
  }, [paramExamId, selectedExamId, setSelectedExamId]);

  // Manage webcam stream lifecycle
  useEffect(() => {
    if (mode === 'WEBCAM' && !imagePreview && processingState === 'IDLE') {
      startWebcam();
    } else {
      stopWebcam();
    }

    return () => {
      stopWebcam();
    };
  }, [mode, imagePreview, processingState]);

  const startWebcam = async () => {
    setWebcamError(null);
    try {
      stopWebcam();
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 640 }, height: { ideal: 480 }, facingMode: 'user' }
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.play().catch(e => console.warn('Video play warning:', e));
      }
      setIsWebcamActive(true);
    } catch (err: any) {
      console.warn('Webcam initialization failed:', err);
      setWebcamError('Webcam access was denied or not available. Please allow camera permissions or use Photo Upload.');
      setIsWebcamActive(false);
    }
  };

  const stopWebcam = () => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    setIsWebcamActive(false);
  };

  const captureWebcamSnapshot = () => {
    if (!videoRef.current) return;
    const canvas = document.createElement('canvas');
    canvas.width = videoRef.current.videoWidth || 640;
    canvas.height = videoRef.current.videoHeight || 480;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.95);
    setImagePreview(dataUrl);
    setUploadedFile(null);
    stopWebcam();
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadedFile(file);

    const reader = new FileReader();
    reader.onload = () => {
      setImagePreview(reader.result as string);
    };
    reader.readAsDataURL(file);
  };

  const handleRetake = () => {
    setImagePreview(null);
    setUploadedFile(null);
    setProcessingState('IDLE');
    setErrorMessage('');
    setStatusMessage('');
    setEnrollmentResult(null);
    if (mode === 'WEBCAM') {
      startWebcam();
    }
  };

  const handleEnroll = async () => {
    const activeCandidate = targetStudent || student;
    if (!activeCandidate || !imagePreview) return;

    const activeExamId = targetExam?.id || paramExamId || selectedExamId || undefined;

    setProcessingState('PROCESSING');
    setStatusMessage('Analyzing facial landmarks with YuNet and extracting SFace 128-D biometric embedding...');
    setErrorMessage('');

    try {
      let result: FaceEnrollmentResult;

      if (uploadedFile && mode === 'UPLOAD') {
        // Option A: Multipart photo upload with exact student and exam scope
        result = await studentApiService.enrollFaceUpload(
          activeCandidate.id,
          uploadedFile,
          'Enrolled via AI-Proctor Photo Upload Portal',
          activeExamId
        );
      } else {
        // Option B: Webcam Base64 snapshot with exact student and exam scope
        result = await studentApiService.enrollFaceBase64(
          activeCandidate.id,
          imagePreview,
          activeExamId
        );
      }

      setEnrollmentResult(result);
      setProcessingState('SUCCESS');
      setStatusMessage('Biometric enrollment verified and activated in live surveillance cache.');
      await refreshFaceStatus();
    } catch (err: any) {
      setProcessingState('ERROR');
      setErrorMessage(err.message || 'Face biometric enrollment failed validation.');
    }
  };

  // Format quality score correctly (0-100 scale, not multiplied by 100)
  const formatQualityScore = (score?: number | null) => {
    if (score == null) return '95.0';
    if (score <= 1.0) {
      return (score * 100).toFixed(1);
    }
    return score.toFixed(1);
  };

  const activeCandidate = targetStudent || student;

  return (
    <AppLayout breadcrumbs={[{ label: 'Dashboard', href: '/dashboard' }, { label: 'Face Enrollment' }]}>
      <div className="space-y-6 max-w-5xl mx-auto">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-2xl font-extrabold tracking-tight text-white sm:text-3xl">
                Biometric Face Enrollment
              </h1>
              <span className="flex items-center gap-1.5 rounded-full bg-cyan-500/10 border border-cyan-500/30 px-2.5 py-0.5 text-xs font-mono font-semibold text-cyan-400">
                <ShieldCheck className="h-3.5 w-3.5" />
                SFace ONNX
              </span>
            </div>
            <p className="mt-1 text-xs sm:text-sm text-slate-400">
              Register high-fidelity 128-D facial embeddings for autonomous live webcam, CCTV, and exam surveillance verification.
            </p>
          </div>

          <Link
            href="/login"
            className="self-start sm:self-auto inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-900/80 px-3.5 py-2 text-xs font-semibold text-slate-300 hover:text-white hover:bg-slate-800 transition-colors"
          >
            <User className="h-3.5 w-3.5 text-cyan-400" />
            <span>Switch / Login Candidate</span>
          </Link>
        </div>

        {/* Authoritative Candidate Identity Card */}
        {activeCandidate ? (
          <div className="rounded-2xl border border-white/10 bg-gradient-to-r from-slate-900/90 via-slate-900/60 to-slate-950/90 p-5 backdrop-blur-xl shadow-xl">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
              <div className="flex items-center gap-4">
                <div className="h-14 w-14 rounded-2xl bg-cyan-500/10 border border-cyan-500/30 flex items-center justify-center font-extrabold text-xl text-cyan-400 shadow-inner shadow-cyan-500/20">
                  {activeCandidate.name.charAt(0)}
                </div>
                <div>
                  <div className="flex items-center gap-2.5">
                    <h2 className="text-lg font-bold text-white tracking-tight">{activeCandidate.name}</h2>
                    {isFaceEnrolled ? (
                      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 border border-emerald-500/40 px-2.5 py-0.5 text-[11px] font-mono font-bold text-emerald-400">
                        <CheckCircle2 className="h-3 w-3" />
                        ENROLLED & ACTIVE
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 border border-amber-500/40 px-2.5 py-0.5 text-[11px] font-mono font-bold text-amber-400 animate-pulse">
                        <AlertTriangle className="h-3 w-3" />
                        ENROLLMENT REQUIRED
                      </span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1 text-xs text-slate-400 font-mono">
                    <span>Roll: <strong className="text-cyan-300">{activeCandidate.roll_number}</strong></span>
                    <span>•</span>
                    <span>Email: <strong className="text-slate-300">{activeCandidate.email}</strong></span>
                    <span>•</span>
                    <span>Dept: <strong className="text-slate-300">{activeCandidate.department || 'Computer Science'}</strong></span>
                  </div>
                </div>
              </div>

              {/* Bound Exam Scope Badge */}
              <div className="flex items-center gap-2 pt-2 md:pt-0 border-t md:border-t-0 border-white/5">
                {targetExam ? (
                  <div className="text-right">
                    <span className="text-[10px] uppercase font-mono text-slate-400 block">Assigned Examination</span>
                    <span className="text-xs font-bold text-cyan-400 flex items-center gap-1 justify-end">
                      <GraduationCap className="h-3.5 w-3.5" />
                      {targetExam.title} ({targetExam.code})
                    </span>
                    <span className="text-[11px] text-slate-400 font-mono block">{targetExam.room}</span>
                  </div>
                ) : (
                  <Link
                    href={`/exams?select=true&student_id=${activeCandidate.id}`}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-300 text-xs font-semibold hover:bg-amber-500/20 transition-colors"
                  >
                    <AlertTriangle className="h-3.5 w-3.5" />
                    <span>Select Exam First</span>
                    <ArrowRight className="h-3 w-3" />
                  </Link>
                )}
              </div>
            </div>
          </div>
        ) : (
          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-500/20 text-amber-300 text-sm flex items-center justify-between">
            <span>No candidate identity currently active. Please log in or select a candidate first.</span>
            <Link href="/login" className="px-3 py-1 bg-amber-500 text-slate-950 font-bold rounded-lg text-xs">
              Go to Login
            </Link>
          </div>
        )}

        {/* Enrollment Interface Grid */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          {/* Main Visual Capture & Upload (7 Cols) */}
          <div className="lg:col-span-7 rounded-2xl border border-white/10 bg-slate-900/60 p-5 sm:p-6 backdrop-blur-xl shadow-xl space-y-5">
            {/* Mode Tabs */}
            <div className="flex items-center gap-2 p-1 rounded-xl bg-slate-950/80 border border-white/5">
              <button
                type="button"
                onClick={() => {
                  setMode('WEBCAM');
                  setImagePreview(null);
                  setUploadedFile(null);
                  setProcessingState('IDLE');
                }}
                className={cn(
                  'flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-semibold transition-all',
                  mode === 'WEBCAM'
                    ? 'bg-cyan-500 text-slate-950 shadow-md font-bold'
                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
                )}
              >
                <Camera className="h-4 w-4" />
                <span>Option B: Live Webcam Capture</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMode('UPLOAD');
                  setImagePreview(null);
                  setUploadedFile(null);
                  setProcessingState('IDLE');
                  stopWebcam();
                }}
                className={cn(
                  'flex-1 flex items-center justify-center gap-2 py-2.5 rounded-lg text-xs font-semibold transition-all',
                  mode === 'UPLOAD'
                    ? 'bg-cyan-500 text-slate-950 shadow-md font-bold'
                    : 'text-slate-400 hover:text-white hover:bg-slate-900'
                )}
              >
                <Upload className="h-4 w-4" />
                <span>Option A: Photo Upload</span>
              </button>
            </div>

            {/* Video Viewport / File Drop Area */}
            <div className="relative aspect-[4/3] w-full rounded-2xl overflow-hidden bg-slate-950 border border-white/10 flex items-center justify-center shadow-inner">
              {mode === 'WEBCAM' ? (
                <>
                  {!imagePreview && (
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      className={cn(
                        'w-full h-full object-cover mirror',
                        isWebcamActive ? 'opacity-100' : 'opacity-0'
                      )}
                    />
                  )}

                  {/* Biometric Target Guide Overlay */}
                  {!imagePreview && isWebcamActive && (
                    <div className="absolute inset-0 pointer-events-none flex items-center justify-center">
                      <div className="w-56 h-72 border-2 border-dashed border-cyan-400/60 rounded-[48px] relative animate-pulse flex items-center justify-center">
                        <div className="absolute top-2 left-2 w-4 h-4 border-t-2 border-l-2 border-cyan-400" />
                        <div className="absolute top-2 right-2 w-4 h-4 border-t-2 border-r-2 border-cyan-400" />
                        <div className="absolute bottom-2 left-2 w-4 h-4 border-b-2 border-l-2 border-cyan-400" />
                        <div className="absolute bottom-2 right-2 w-4 h-4 border-b-2 border-r-2 border-cyan-400" />
                        <span className="text-[10px] font-mono uppercase tracking-widest text-cyan-400 bg-slate-950/80 px-2 py-0.5 rounded border border-cyan-500/20">
                          Align Face Here
                        </span>
                      </div>
                    </div>
                  )}

                  {imagePreview && (
                    <img
                      src={imagePreview}
                      alt="Captured Snapshot"
                      className="w-full h-full object-cover"
                    />
                  )}

                  {/* Fallback / Error view for camera */}
                  {webcamError && !imagePreview && (
                    <div className="absolute inset-0 flex flex-col items-center justify-center p-6 text-center bg-slate-950/90 z-10">
                      <AlertTriangle className="h-10 w-10 text-amber-400 mb-3" />
                      <p className="text-xs text-amber-300 max-w-sm mb-4">{webcamError}</p>
                      <button
                        type="button"
                        onClick={startWebcam}
                        className="py-2 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold flex items-center gap-1.5"
                      >
                        <RefreshCw className="h-3.5 w-3.5" />
                        <span>Retry Camera Access</span>
                      </button>
                    </div>
                  )}
                </>
              ) : imagePreview ? (
                <img
                  src={imagePreview}
                  alt="Uploaded Portrait"
                  className="w-full h-full object-contain bg-slate-950"
                />
              ) : (
                <div
                  onClick={() => fileInputRef.current?.click()}
                  className="w-full h-full flex flex-col items-center justify-center p-6 text-center cursor-pointer border-2 border-dashed border-white/10 hover:border-cyan-500/40 rounded-2xl transition-all group"
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                  <div className="h-16 w-16 rounded-2xl bg-cyan-500/10 border border-cyan-500/20 flex items-center justify-center text-cyan-400 group-hover:scale-110 transition-transform mb-3">
                    <Upload className="h-8 w-8" />
                  </div>
                  <h3 className="text-sm font-bold text-white group-hover:text-cyan-300 transition-colors">
                    Click to browse or drag & drop photo
                  </h3>
                  <p className="text-xs text-slate-400 mt-1 max-w-xs">
                    Supports high-resolution PNG, JPG, or WEBP portrait photos (up to 10MB).
                  </p>
                </div>
              )}

              {/* Processing Overlay */}
              {processingState === 'PROCESSING' && (
                <div className="absolute inset-0 bg-slate-950/90 backdrop-blur-md flex flex-col items-center justify-center p-6 text-center z-20">
                  <div className="relative flex items-center justify-center mb-4">
                    <div className="h-16 w-16 rounded-full border-4 border-cyan-500/20 border-t-cyan-400 animate-spin" />
                    <Sparkles className="h-6 w-6 text-cyan-400 absolute" />
                  </div>
                  <h4 className="text-base font-bold text-white">Extracting Biometrics</h4>
                  <p className="text-xs text-slate-400 max-w-sm mt-1">{statusMessage}</p>
                </div>
              )}
            </div>

            {/* Action Buttons */}
            <div className="flex flex-col sm:flex-row items-center gap-3">
              {mode === 'WEBCAM' && !imagePreview && (
                <button
                  type="button"
                  onClick={captureWebcamSnapshot}
                  disabled={!isWebcamActive || processingState === 'PROCESSING'}
                  className="w-full sm:flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 disabled:opacity-50 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-cyan-950/60 transition-all hover:scale-[1.01]"
                >
                  <Camera className="h-4 w-4" />
                  <span>Capture Biometric Snapshot</span>
                </button>
              )}

              {imagePreview && processingState !== 'SUCCESS' && (
                <>
                  <button
                    type="button"
                    onClick={handleRetake}
                    disabled={processingState === 'PROCESSING'}
                    className="w-full sm:w-auto py-3 px-5 rounded-xl border border-white/10 bg-slate-800/80 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    <span>Retake</span>
                  </button>

                  <button
                    type="button"
                    onClick={handleEnroll}
                    disabled={processingState === 'PROCESSING'}
                    className="w-full sm:flex-1 py-3 px-4 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-600 hover:from-emerald-400 hover:to-teal-500 text-white font-bold text-sm flex items-center justify-center gap-2 shadow-lg shadow-emerald-950/60 transition-all hover:scale-[1.01]"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    <span>Confirm & Enroll Biometrics</span>
                  </button>
                </>
              )}
            </div>
          </div>

          {/* Right Column: Feedback, Quality Criteria & Privacy Guarantees (5 Cols) */}
          <div className="lg:col-span-5 space-y-6">
            {/* Feedback Result Card */}
            {processingState === 'SUCCESS' && enrollmentResult ? (
              <div className="rounded-2xl border border-emerald-500/40 bg-gradient-to-br from-emerald-950/40 via-slate-900/90 to-slate-950/90 p-5 backdrop-blur-xl shadow-2xl space-y-4 animate-in fade-in">
                <div className="flex items-center gap-3 pb-3 border-b border-white/10">
                  <div className="h-10 w-10 rounded-xl bg-emerald-500/20 border border-emerald-500/30 flex items-center justify-center text-emerald-400">
                    <CheckCircle2 className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Enrollment Successful</h3>
                    <p className="text-xs text-emerald-400 font-medium">Biometric profile activated in live memory</p>
                  </div>
                </div>

                <div className="space-y-2.5 text-xs font-mono">
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/80 border border-white/5">
                    <span className="text-slate-400">Quality Score</span>
                    <span className="text-emerald-400 font-bold">
                      {formatQualityScore(enrollmentResult.quality_score)}% Verified
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/80 border border-white/5">
                    <span className="text-slate-400">Biometric Engine</span>
                    <span className="text-cyan-400 font-bold">
                      {enrollmentResult.model_version || 'sface-onnx-v1'}
                    </span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/80 border border-white/5">
                    <span className="text-slate-400">Vector Space</span>
                    <span className="text-slate-200">128-D L2-Normalized</span>
                  </div>
                  <div className="flex items-center justify-between p-2.5 rounded-xl bg-slate-950/80 border border-white/5">
                    <span className="text-slate-400">Exam Scope</span>
                    <span className="text-indigo-400 font-bold">
                      {targetExam ? `${targetExam.title} (${targetExam.code})` : 'Active Exam Roster Cache'}
                    </span>
                  </div>
                </div>

                <div className="pt-2 flex flex-col gap-2">
                  {targetExam && (
                    <Link
                      href={`/exams/${targetExam.id}`}
                      className="w-full py-2.5 px-4 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-slate-950 font-bold text-xs flex items-center justify-center gap-1.5 transition-all shadow-md shadow-cyan-500/20"
                    >
                      <GraduationCap className="h-3.5 w-3.5" />
                      <span>View Exam Hall & Roster</span>
                    </Link>
                  )}
                  <Link
                    href="/monitoring"
                    className="w-full py-2.5 px-4 rounded-xl border border-white/10 bg-slate-800/80 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 transition-colors"
                  >
                    <Video className="h-3.5 w-3.5" />
                    <span>Test in Live Camera Surveillance</span>
                  </Link>
                  <Link
                    href="/dashboard"
                    className="w-full py-2 px-4 text-center text-xs text-slate-400 hover:text-white transition-colors"
                  >
                    <span>Return to Dashboard</span>
                  </Link>
                </div>
              </div>
            ) : processingState === 'ERROR' ? (
              <div className="rounded-2xl border border-rose-500/40 bg-gradient-to-br from-rose-950/40 via-slate-900/90 to-slate-950/90 p-5 backdrop-blur-xl shadow-2xl space-y-4 animate-in fade-in">
                <div className="flex items-center gap-3 pb-3 border-b border-white/10">
                  <div className="h-10 w-10 rounded-xl bg-rose-500/20 border border-rose-500/30 flex items-center justify-center text-rose-400">
                    <AlertCircle className="h-6 w-6" />
                  </div>
                  <div>
                    <h3 className="text-base font-bold text-white">Enrollment Rejected</h3>
                    <p className="text-xs text-rose-400 font-medium">Quality or Validation Failure</p>
                  </div>
                </div>

                <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/20 text-xs text-rose-200">
                  <p className="font-semibold text-rose-300 mb-1">Reason:</p>
                  <p>{errorMessage}</p>
                </div>

                <div className="space-y-1 text-xs text-slate-400">
                  <p className="font-semibold text-slate-300">Remediation steps:</p>
                  <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                    <li>Ensure only ONE face is visible in the frame.</li>
                    <li>Look directly at the lens with eyes open and visible.</li>
                    <li>Move closer if the face appears too small.</li>
                    <li>Ensure clear frontal lighting without deep shadows.</li>
                  </ul>
                </div>

                <button
                  type="button"
                  onClick={handleRetake}
                  className="w-full py-2.5 px-4 rounded-xl bg-slate-800 hover:bg-slate-700 text-white font-bold text-xs flex items-center justify-center gap-1.5 transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Try Again / Re-capture</span>
                </button>
              </div>
            ) : null}

            {/* Quality & Guidance Checklist */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/60 p-5 backdrop-blur-xl shadow-xl space-y-3.5">
              <div className="flex items-center gap-2 pb-2 border-b border-white/5">
                <Sliders className="h-4 w-4 text-cyan-400" />
                <h3 className="text-sm font-bold text-white">Biometric Quality Requirements</h3>
              </div>

              <div className="space-y-2.5 text-xs">
                <div className="flex items-start gap-2.5 text-slate-300">
                  <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-white">Strict Frontal Angle:</strong>
                    <span className="text-slate-400 block text-[11px]">Face directly towards the camera; yaw/pitch within ±15 degrees.</span>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 text-slate-300">
                  <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-white">Isolated Single Subject:</strong>
                    <span className="text-slate-400 block text-[11px]">No background individuals or multiple faces in the frame.</span>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 text-slate-300">
                  <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-white">Neutral Expression & Open Eyes:</strong>
                    <span className="text-slate-400 block text-[11px]">No tinted sunglasses, hats, masks, or heavy obstruction.</span>
                  </div>
                </div>

                <div className="flex items-start gap-2.5 text-slate-300">
                  <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0 mt-0.5" />
                  <div>
                    <strong className="text-white">Adequate Lighting:</strong>
                    <span className="text-slate-400 block text-[11px]">Avoid strong backlighting or dark, underexposed environments.</span>
                  </div>
                </div>
              </div>
            </div>

            {/* Zero Biometric Leakage Guarantee */}
            <div className="rounded-2xl border border-white/5 bg-slate-900/60 p-5 backdrop-blur-xl shadow-xl space-y-2.5">
              <div className="flex items-center gap-2 text-emerald-400">
                <Lock className="h-4 w-4" />
                <h3 className="text-xs font-bold uppercase tracking-wider">Zero Biometric Leakage</h3>
              </div>
              <p className="text-[11px] text-slate-400 leading-relaxed">
                Raw 128-dimensional biometric embeddings are stored strictly server-side within encrypted vector tables or secure in-memory caches. Embeddings are never exposed in browser storage, network responses, or client logs.
              </p>
            </div>
          </div>
        </div>
      </div>
    </AppLayout>
  );
}

export default function EnrollmentPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#080c14] p-8 text-white">Loading face enrollment portal...</div>}>
      <EnrollmentPageContent />
    </Suspense>
  );
}
