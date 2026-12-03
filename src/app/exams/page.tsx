'use client';

import React, { useState, useEffect, Suspense } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { AppLayout } from '@/components/layout/AppLayout';
import { DataTable, Column } from '@/components/ui/DataTable';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { mockExams } from '@/data/mockExams';
import { examService } from '@/services/exam';
import { studentApiService } from '@/services/student';
import { useStudentAuth } from '@/context/StudentContext';
import { Exam, StudentProfile } from '@/types';
import { 
  GraduationCap, 
  Plus, 
  Eye, 
  Video, 
  FileText, 
  Calendar, 
  Clock, 
  Users, 
  Search, 
  SlidersHorizontal,
  CheckCircle2,
  ArrowRight,
  ShieldAlert,
  Sparkles,
  RefreshCw,
  UserCheck
} from 'lucide-react';

function ExamsListPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const isSelectMode = searchParams.get('select') === 'true';
  const paramStudentId = searchParams.get('student_id');

  const { student, setSelectedExamId, setStudentDirectly } = useStudentAuth();
  const [candidateProfile, setCandidateProfile] = useState<StudentProfile | null>(student);
  const [exams, setExams] = useState<Exam[]>(mockExams);
  const [selectedStatus, setSelectedStatus] = useState<string>('ALL');
  const [assigningExamId, setAssigningExamId] = useState<string | null>(null);
  const [assignError, setAssignError] = useState<string | null>(null);

  // Load candidate profile if student_id is passed in query
  useEffect(() => {
    async function loadCandidate() {
      const targetId = paramStudentId || student?.id || (typeof window !== 'undefined' ? sessionStorage.getItem('ai_proctor_student_id') : null);
      if (targetId) {
        if (!student || student.id !== targetId) {
          const profile = await studentApiService.getStudent(targetId);
          if (profile) {
            setCandidateProfile(profile);
            setStudentDirectly(profile);
          }
        } else {
          setCandidateProfile(student);
        }
      }
    }
    loadCandidate();
  }, [paramStudentId, student, setStudentDirectly]);

  // Load available exams from authoritative FastAPI backend
  useEffect(() => {
    async function load() {
      const data = await examService.getExams();
      if (data && data.length > 0) {
        setExams(data);
      }
    }
    load();
  }, []);

  const handleSelectExam = async (exam: Exam) => {
    const candidateId = candidateProfile?.id || paramStudentId;
    if (!candidateId) {
      setAssignError('No active candidate identity detected. Please register or log in first.');
      return;
    }

    setAssigningExamId(exam.id);
    setAssignError(null);

    try {
      // 1. Assign or verify candidate in exam_students roster
      await examService.addStudentToRoster(exam.id, {
        student_id: candidateId,
        seat_number: 'B4-01',
        camera_id: 'cam-01'
      });

      // 2. Preserve selected exam in context and session storage
      setSelectedExamId(exam.id);
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('ai_proctor_selected_exam_id', exam.id);
      }

      // 3. Navigate to face enrollment with explicit candidate and exam identities
      router.push(`/enrollment?student_id=${encodeURIComponent(candidateId)}&exam_id=${encodeURIComponent(exam.id)}`);
    } catch (err: any) {
      console.warn('Exam assignment warning:', err);
      // Even if already assigned (409/duplicate), proceed with enrollment for that exam
      setSelectedExamId(exam.id);
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('ai_proctor_selected_exam_id', exam.id);
      }
      router.push(`/enrollment?student_id=${encodeURIComponent(candidateId)}&exam_id=${encodeURIComponent(exam.id)}`);
    } finally {
      setAssigningExamId(null);
    }
  };

  const filteredExams = React.useMemo(() => {
    if (selectedStatus === 'ALL') return exams;
    return exams.filter((e) => e.status === selectedStatus);
  }, [exams, selectedStatus]);

  const columns: Column<Exam>[] = [
    {
      key: 'title',
      header: 'Exam Name',
      render: (exam) => (
        <div>
          <div className="font-bold text-white text-sm hover:text-cyan-400 transition-colors">
            <Link href={`/exams/${exam.id}`}>{exam.title}</Link>
          </div>
          <div className="text-[11px] text-slate-400 font-mono flex items-center gap-1.5 mt-0.5">
            <span className="text-cyan-400 font-semibold">{exam.code}</span>
            <span>•</span>
            <span>{exam.room}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'subject',
      header: 'Subject',
      render: (exam) => (
        <span className="text-slate-300 font-medium">{exam.subject}</span>
      ),
    },
    {
      key: 'date',
      header: 'Date & Time',
      render: (exam) => (
        <div className="text-xs">
          <div className="text-white font-medium flex items-center gap-1">
            <Calendar className="h-3 w-3 text-slate-400" />
            <span>{exam.date}</span>
          </div>
          <div className="text-slate-400 font-mono text-[11px] mt-0.5 flex items-center gap-1">
            <Clock className="h-3 w-3 text-slate-500" />
            <span>{exam.startTime} - {exam.endTime}</span>
          </div>
        </div>
      ),
    },
    {
      key: 'totalStudents',
      header: 'Students',
      render: (exam) => (
        <div className="text-xs">
          <span className="font-bold text-white font-mono">{exam.totalStudents}</span>
          <span className="text-slate-400 text-[11px] ml-1">Enrolled</span>
          {exam.status === 'LIVE' && (
            <div className="text-[10px] text-emerald-400 font-medium">
              {exam.activeStudents} Present
            </div>
          )}
        </div>
      ),
    },
    {
      key: 'status',
      header: 'Status',
      render: (exam) => <StatusBadge status={exam.status} size="sm" />,
    },
    {
      key: 'actions',
      header: isSelectMode ? 'Candidate Selection' : 'Actions',
      className: 'text-right',
      render: (exam) => (
        <div className="flex items-center justify-end gap-2">
          {isSelectMode ? (
            <button
              onClick={() => handleSelectExam(exam)}
              disabled={assigningExamId === exam.id}
              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-cyan-500 to-blue-600 hover:from-cyan-400 hover:to-blue-500 px-3.5 py-1.5 text-xs font-bold text-white shadow-md shadow-cyan-950/40 transition-all hover:scale-[1.02] disabled:opacity-50"
            >
              {assigningExamId === exam.id ? (
                <>
                  <RefreshCw className="h-3.5 w-3.5 animate-spin" />
                  <span>Assigning...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>Select & Enroll</span>
                </>
              )}
            </button>
          ) : (
            <>
              <Link
                href={`/exams/${exam.id}`}
                className="rounded-lg p-1.5 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors"
                title="View Details"
              >
                <Eye className="h-4 w-4" />
              </Link>

              {exam.status === 'LIVE' ? (
                <Link
                  href="/monitoring"
                  className="inline-flex items-center gap-1 rounded-lg bg-cyan-500/10 px-2.5 py-1 text-[11px] font-semibold text-cyan-400 border border-cyan-500/30 hover:bg-cyan-500/20 transition-all"
                >
                  <Video className="h-3.5 w-3.5" />
                  <span>Monitor</span>
                </Link>
              ) : (
                <Link
                  href="/reports"
                  className="rounded-lg p-1.5 text-slate-400 hover:text-slate-200 hover:bg-slate-800 transition-colors"
                  title="View Report"
                >
                  <FileText className="h-4 w-4" />
                </Link>
              )}
            </>
          )}
        </div>
      ),
    },
  ];

  return (
    <AppLayout breadcrumbs={[{ label: 'Dashboard', href: '/dashboard' }, { label: 'Exams' }]}>
      <div className="space-y-6">
        {/* Candidate Selection Mode Banner */}
        {isSelectMode && (
          <div className="rounded-2xl border border-cyan-500/30 bg-gradient-to-r from-cyan-950/40 via-slate-900/90 to-slate-950/90 p-5 backdrop-blur-xl shadow-xl space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div className="flex items-center gap-3.5">
                <div className="h-12 w-12 rounded-xl bg-cyan-500/20 border border-cyan-500/40 flex items-center justify-center text-cyan-400">
                  <UserCheck className="h-6 w-6" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-mono uppercase tracking-widest text-cyan-400 font-bold">
                      Candidate Onboarding Step 2 of 3
                    </span>
                  </div>
                  <h2 className="text-lg font-extrabold text-white">
                    Select Your Examination Hall Session
                  </h2>
                </div>
              </div>

              {candidateProfile && (
                <div className="flex flex-col sm:items-end text-xs font-mono">
                  <div className="text-white font-bold">{candidateProfile.name}</div>
                  <div className="text-slate-400">
                    Roll: <span className="text-cyan-300 font-bold">{candidateProfile.roll_number}</span> • {candidateProfile.email}
                  </div>
                </div>
              )}
            </div>

            <p className="text-xs text-slate-300">
              Select the exam you are taking from the list below. Your identity will be registered in the exam&apos;s authoritative roster before proceeding to SFace biometric face enrollment.
            </p>

            {assignError && (
              <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs">
                {assignError}
              </div>
            )}
          </div>
        )}

        {/* Top Header */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl font-extrabold text-white tracking-tight sm:text-3xl">
              {isSelectMode ? 'Available Examinations' : 'Examination Sessions'}
            </h1>
            <p className="mt-1 text-xs sm:text-sm text-slate-400">
              {isSelectMode 
                ? 'Select the exam session to bind with your biometric profile.' 
                : 'Manage scheduled, active, and completed proctored examination halls.'}
            </p>
          </div>

          {!isSelectMode && (
            <Link
              href="/exams/create"
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 px-4 py-2.5 text-xs sm:text-sm font-bold text-slate-950 shadow-lg shadow-cyan-950/40 transition-all hover:scale-[1.02]"
            >
              <Plus className="h-4 w-4" />
              <span>Create New Exam</span>
            </Link>
          )}
        </div>

        {/* Filter Pills */}
        <div className="flex flex-wrap items-center gap-2">
          {['ALL', 'LIVE', 'SCHEDULED', 'COMPLETED'].map((status) => (
            <button
              key={status}
              onClick={() => setSelectedStatus(status)}
              className={`rounded-xl px-3.5 py-1.5 text-xs font-semibold transition-all ${
                selectedStatus === status
                  ? 'bg-cyan-500/20 text-cyan-300 border border-cyan-500/40 shadow-sm'
                  : 'bg-slate-900/60 text-slate-400 border border-white/5 hover:text-white hover:bg-slate-800'
              }`}
            >
              {status === 'ALL' ? 'All Sessions' : status}
            </button>
          ))}
        </div>

        {/* Data Table */}
        <DataTable
          data={filteredExams}
          columns={columns}
          searchKey="title"
          searchPlaceholder="Search examination by name..."
          emptyMessage="No examinations found matching your criteria."
        />
      </div>
    </AppLayout>
  );
}

export default function ExamsListPage() {
  return (
    <Suspense fallback={<div className="min-h-screen bg-[#080c14] p-8 text-white">Loading examinations...</div>}>
      <ExamsListPageContent />
    </Suspense>
  );
}
