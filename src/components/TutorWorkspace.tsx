import React, { useEffect, useMemo, useState } from 'react';
import {
  Course,
  CourseQuestion,
  Enrollment,
  SharedMaterial,
  LanguageTest,
  AudioSubmission,
  TutorRating,
  WordGameScore,
  UserProfile,
  DailyLiveSession,
  ClassEmailNotification,
  SecurityAuditLog,
} from '../types';
import { CourseQAChatbox } from './CourseQAChatbox';
import { JitsiMeeting } from './JitsiMeeting';
import { playAudioChime } from '../utils/audio';
import {
  ShieldAlert,
  Users,
  Image as ImageIcon,
  FileUp,
  ClipboardPlus,
  Volume2,
  Star,
  Check,
  Ban,
  Video,
  Calendar,
  Mail,
  Receipt,
  Download,
  Send,
  ShieldCheck,
  UserPlus,
  BookOpen,
  Trash2,
  Pencil,
  MessageSquare,
  Gamepad2,
} from 'lucide-react';

interface TutorWorkspaceProps {
  currentUser: UserProfile | null;
  users: UserProfile[];
  auditLogs: SecurityAuditLog[];
  courses: Course[];
  enrollments: Enrollment[];
  liveSessions: DailyLiveSession[];
  emailNotifications: ClassEmailNotification[];
  materials: SharedMaterial[];
  tests: LanguageTest[];
  audioSubmissions: AudioSubmission[];
  ratings: TutorRating[];
  wordGameScores: WordGameScore[];
  questions?: CourseQuestion[];
  onReplyQuestion?: (questionId: string, tutorReply: string) => Promise<void> | void;
  onSaveCourse?: (course: Omit<Course, 'id'> & { id?: string }) => Promise<void> | void;
  onDeleteCourse?: (courseId: string) => Promise<void> | void;
  onVerifyEnrollment: (enrollmentId: string, status: 'completed' | 'revoked') => void;
  onAddOrUpdateLiveSession: (
    session: Omit<DailyLiveSession, 'id' | 'updatedAt'>
  ) => Promise<void> | void;
  onUpdateSessionStatus: (
    sessionId: string,
    status: DailyLiveSession['status']
  ) => Promise<void> | void;
  onSendClassEmail: (email: Omit<ClassEmailNotification, 'id' | 'sentAt'>) => void;
  onAddMaterial: (
    material: Omit<SharedMaterial, 'id' | 'createdAt'>,
    file?: File
  ) => Promise<SharedMaterial>;
  onCreateTest: (test: Omit<LanguageTest, 'id' | 'createdAt'>) => Promise<void>;
  onFeedbackAudio: (submissionId: string, feedback: string) => void;
  onToggleUserSuspended: (uid: string) => void;
  onToggleTestAccess: (uid: string) => Promise<UserProfile>;
  onUpdateTutorCredentials: (input: {
    targetUid: string;
    adminPassword: string;
    adminPin: string;
    newPassword: string;
    generatePin: boolean;
  }) => Promise<{
    targetUid: string;
    targetName: string;
    passwordChanged: boolean;
    generatedPin?: string;
  }>;
  onCreateTutorAccount: (params: {
    fullName: string;
    email: string;
    password: string;
    adminPin: string;
  }) => void;
}

type CourseFormState = {
  id?: string;
  title: string;
  languageName: string;
  category: 'kenyan' | 'foreign';
  audience: 'adult' | 'children';
  sessionDurationMinutes: 60 | 180;
  level: string;
  perSessionPriceKes: string;
  monthlyPassPriceKes: string;
  jitsiRoomName: string;
  pdfTitle: string;
  lessonsCount: string;
  imageUrl: string;
  description: string;
};

interface TutorWordGameItem {
  id: string;
  target_word: string;
  english_translation: string;
  clue: string;
  lang_code: string;
  audio_material_id: string | null;
  audio_title?: string | null;
}

function createCourseFormState(audience: 'adult' | 'children' = 'adult'): CourseFormState {
  return {
    id: undefined,
    title: '',
    languageName: '',
    category: 'kenyan',
    audience,
    sessionDurationMinutes: audience === 'children' ? 60 : 180,
    level: 'Beginner to Intermediate',
    perSessionPriceKes: audience === 'children' ? '1000' : '1500',
    monthlyPassPriceKes: audience === 'children' ? '6400' : '9600',
    jitsiRoomName: '',
    pdfTitle: '',
    lessonsCount: '10',
    imageUrl: '',
    description: '',
  };
}

function editCourseToFormState(course: Course): CourseFormState {
  return {
    id: course.id,
    title: course.title,
    languageName: course.languageName,
    category: course.category,
    audience: course.audience,
    sessionDurationMinutes: course.sessionDurationMinutes === 60 ? 60 : 180,
    level: course.level,
    perSessionPriceKes: String(course.perSessionPriceKes),
    monthlyPassPriceKes: String(course.monthlyPassPriceKes),
    jitsiRoomName: course.jitsiRoomName,
    pdfTitle: course.pdfTitle,
    lessonsCount: String(course.lessonsCount),
    imageUrl: course.imageUrl,
    description: course.description,
  };
}

export const TutorWorkspace: React.FC<TutorWorkspaceProps> = ({
  currentUser,
  users,
  auditLogs,
  courses,
  enrollments,
  liveSessions,
  emailNotifications,
  materials,
  tests,
  audioSubmissions,
  ratings,
  wordGameScores,
  questions = [],
  onReplyQuestion,
  onSaveCourse,
  onDeleteCourse,
  onVerifyEnrollment,
  onAddOrUpdateLiveSession,
  onUpdateSessionStatus,
  onSendClassEmail,
  onAddMaterial,
  onCreateTest,
  onFeedbackAudio,
  onToggleUserSuspended,
  onToggleTestAccess,
  onUpdateTutorCredentials,
  onCreateTutorAccount,
}) => {
  const [section, setSection] = useState<
    | 'students'
    | 'courses'
    | 'live_schedule'
    | 'attendance'
    | 'word_games'
    | 'reports'
    | 'materials'
    | 'tests'
    | 'qa'
    | 'feedback'
    | 'admin_security'
  >('students');

  const courseById = useMemo(() => {
    const map = new Map<string, Course>();
    courses.forEach((c) => map.set(c.id, c));
    return map;
  }, [courses]);

  const userById = useMemo(() => {
    const map = new Map<string, UserProfile>();
    users.forEach((u) => map.set(u.uid, u));
    return map;
  }, [users]);

  const defaultCourseId = courses[0]?.id || 'swahili-adult-101';

  const [courseForm, setCourseForm] = useState<CourseFormState>(() =>
    createCourseFormState('adult')
  );
  const [editingCourseObj, setEditingCourseObj] = useState<Course | null>(null);
  const [courseSearch, setCourseSearch] = useState('');
  const [courseNotice, setCourseNotice] = useState<string | null>(null);
  const [courseSaving, setCourseSaving] = useState(false);

  const todayStr = new Date().toISOString().slice(0, 10);
  const [sessCourseId, setSessCourseId] = useState(defaultCourseId);
  const [sessDate, setSessDate] = useState(todayStr);
  const [sessStart, setSessStart] = useState('18:00 EAT');
  const [sessEnd, setSessEnd] = useState('21:00 EAT');
  const [sessTopic, setSessTopic] = useState('');
  const [sessNotice, setSessNotice] = useState<string | null>(null);
  const [sessNoticeIsError, setSessNoticeIsError] = useState(false);
  const [isPublishingSession, setIsPublishingSession] = useState(false);
  const [activeTutorMeeting, setActiveTutorMeeting] = useState<DailyLiveSession | null>(null);

  const [emailTarget, setEmailTarget] = useState<Enrollment | 'all_course' | null>(null);
  const [emailCourseId, setEmailCourseId] = useState(defaultCourseId);
  const [emailSubject, setEmailSubject] = useState('');
  const [emailClassTime, setEmailClassTime] = useState(`${todayStr} · 18:00 - 21:00 EAT`);
  const [emailBody, setEmailBody] = useState('');
  const [emailSentBanner, setEmailSentBanner] = useState<string | null>(null);

  const [reportDateFilter, setReportDateFilter] = useState<string>('all');

  const [matCourseId, setMatCourseId] = useState(defaultCourseId);
  const [matType, setMatType] = useState<'image' | 'pdf' | 'audio'>('image');
  const [matTitle, setMatTitle] = useState('');
  const [matDesc, setMatDesc] = useState('');
  const [matUrl, setMatUrl] = useState(
    '/src/assets/images/nairobi_market_visual_lesson_1794674778595.jpg'
  );
  const [matFileName, setMatFileName] = useState('visual_explanation_card.jpg');
  const [matFile, setMatFile] = useState<File | null>(null);
  const [matFileInputKey, setMatFileInputKey] = useState(0);
  const [matNotice, setMatNotice] = useState<string | null>(null);
  const [matNoticeIsError, setMatNoticeIsError] = useState(false);
  const [isPublishingMaterial, setIsPublishingMaterial] = useState(false);

  const [testCourseId, setTestCourseId] = useState(defaultCourseId);
  const [testTitle, setTestTitle] = useState('');
  const [qPrompt, setQPrompt] = useState('');
  const [optA, setOptA] = useState('');
  const [optB, setOptB] = useState('');
  const [optC, setOptC] = useState('');
  const [correctIdx, setCorrectIdx] = useState(0);
  const [testNotice, setTestNotice] = useState<string | null>(null);
  const [testNoticeIsError, setTestNoticeIsError] = useState(false);
  const [isPublishingTest, setIsPublishingTest] = useState(false);

  const [audioNotes, setAudioNotes] = useState<Record<string, string>>({});
  const [attendanceSessionId, setAttendanceSessionId] = useState('');
  const [attendanceRoster, setAttendanceRoster] = useState<Record<string, unknown>[]>([]);
  const [attendanceNotice, setAttendanceNotice] = useState('');
  const [attendanceSaving, setAttendanceSaving] = useState(false);
  const [makeupRequests, setMakeupRequests] = useState<Record<string, unknown>[]>([]);
  const [makeupSessionByCredit, setMakeupSessionByCredit] = useState<Record<string, string>>({});
  const [makeupBusyId, setMakeupBusyId] = useState<string | null>(null);

  const [newTutorName, setNewTutorName] = useState('');
  const [newTutorEmail, setNewTutorEmail] = useState('');
  const [newTutorPass, setNewTutorPass] = useState('');
  const [newTutorPin, setNewTutorPin] = useState('');
  const [adminNotice, setAdminNotice] = useState<string | null>(null);
  const [credentialTargetUid, setCredentialTargetUid] = useState(currentUser?.uid || '');
  const [adminCurrentPassword, setAdminCurrentPassword] = useState('');
  const [adminCurrentPin, setAdminCurrentPin] = useState('');
  const [replacementTutorPassword, setReplacementTutorPassword] = useState('');
  const [generateReplacementPin, setGenerateReplacementPin] = useState(true);
  const [credentialBusy, setCredentialBusy] = useState(false);
  const [credentialNotice, setCredentialNotice] = useState('');
  const [credentialNoticeIsError, setCredentialNoticeIsError] = useState(false);
  const [credentialResult, setCredentialResult] = useState<{
    targetUid: string;
    targetName: string;
    passwordChanged: boolean;
    generatedPin?: string;
  } | null>(null);
  const [testAccessNotice, setTestAccessNotice] = useState('');
  const [testAccessNoticeIsError, setTestAccessNoticeIsError] = useState(false);
  const [testAccessBusyUid, setTestAccessBusyUid] = useState<string | null>(null);
  const [wordGameCourseId, setWordGameCourseId] = useState(
    courses.find((course) => course.audience === 'children')?.id || defaultCourseId
  );
  const [wordGameItems, setWordGameItems] = useState<TutorWordGameItem[]>([]);
  const [wordGameLoading, setWordGameLoading] = useState(false);
  const [wordGameTarget, setWordGameTarget] = useState('');
  const [wordGameTranslation, setWordGameTranslation] = useState('');
  const [wordGameClue, setWordGameClue] = useState('');
  const [wordGameLangCode, setWordGameLangCode] = useState('sw-KE');
  const [wordGameAudioId, setWordGameAudioId] = useState('');
  const [wordGameNotice, setWordGameNotice] = useState('');
  const [wordGameNoticeIsError, setWordGameNoticeIsError] = useState(false);
  const [wordGameSaving, setWordGameSaving] = useState(false);
  const [wordGameBusyId, setWordGameBusyId] = useState<string | null>(null);
  const selectedAttendanceSession = liveSessions.find(
    (session) => session.id === attendanceSessionId
  );
  const childrenCourses = courses.filter((course) => course.audience === 'children');

  useEffect(() => {
    const childrenCourse = courses.find((course) => course.audience === 'children');
    if (
      childrenCourse &&
      !courses.some(
        (course) => course.id === wordGameCourseId && course.audience === 'children'
      )
    ) {
      setWordGameCourseId(childrenCourse.id);
    }
  }, [courses, wordGameCourseId]);

  useEffect(() => {
    if (section !== 'word_games' || !wordGameCourseId) return;
    let active = true;
    setWordGameItems([]);
    setWordGameNotice('');
    setWordGameNoticeIsError(false);
    setWordGameLoading(true);
    fetch(`/api/tutor/word-games?course_id=${encodeURIComponent(wordGameCourseId)}`)
      .then(async (response) => {
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Unable to load course word-game items.');
        }
        return response.json();
      })
      .then((data) => {
        if (active) setWordGameItems(Array.isArray(data.items) ? data.items : []);
      })
      .catch((error: unknown) => {
        if (active) {
          setWordGameNotice(
            error instanceof Error ? error.message : 'Unable to load course word-game items.'
          );
          setWordGameNoticeIsError(true);
        }
      })
      .finally(() => {
        if (active) setWordGameLoading(false);
      });
    return () => {
      active = false;
    };
  }, [section, wordGameCourseId]);

  useEffect(() => {
    if (section !== 'attendance') return;
    let active = true;
    setAttendanceNotice('');

    fetch('/api/tutor/makeups')
      .then(async (response) => {
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Unable to load make-up requests.');
        }
        return response.json();
      })
      .then((data) => {
        if (active) setMakeupRequests(Array.isArray(data.requests) ? data.requests : []);
      })
      .catch((error: unknown) => {
        if (active) {
          setAttendanceNotice(
            error instanceof Error ? error.message : 'Unable to load make-up requests.'
          );
        }
      });

    if (!attendanceSessionId) {
      setAttendanceRoster([]);
      return () => {
        active = false;
      };
    }

    fetch(`/api/tutor/attendance?session_id=${encodeURIComponent(attendanceSessionId)}`)
      .then(async (response) => {
        if (!response.ok) {
          const data = await response.json().catch(() => null);
          throw new Error(data?.error || 'Unable to load the attendance roster.');
        }
        return response.json();
      })
      .then((data) => {
        if (active) {
          setAttendanceRoster(Array.isArray(data.students) ? data.students : []);
        }
      })
      .catch((error: unknown) => {
        if (active) {
          setAttendanceNotice(
            error instanceof Error ? error.message : 'Unable to load the attendance roster.'
          );
        }
      });

    return () => {
      active = false;
    };
  }, [attendanceSessionId, section]);

  if (!currentUser || currentUser.role !== 'tutor' || !currentUser.isAdmin) {
    return (
      <div className="max-w-3xl mx-auto px-4 py-16">
        <div className="bg-white border border-red-200 rounded-2xl p-8 text-center space-y-4">
          <div className="w-12 h-12 rounded-full bg-red-50 text-red-600 flex items-center justify-center mx-auto">
            <ShieldAlert className="w-6 h-6" />
          </div>
          <div className="text-xs font-mono font-semibold text-red-600">
            403 FORBIDDEN · TUTOR ACCESS REQUIRED
          </div>
          <h1 className="font-display text-2xl font-semibold text-[#18181B]">
            Students Have No Access to Tutor Tools
          </h1>
          <p className="text-sm text-[#52525B] max-w-md mx-auto">
            Only authenticated tutors and administrators can access enrolled student records, transaction reports, or live session controls.
          </p>
        </div>
      </div>
    );
  }

  const resolveCourseForId = (id: string): Course =>
    courseById.get(id) ||
    courses[0] || {
      id: 'swahili-adult-101',
      title: 'Conversational Kiswahili for Professionals & Expats',
      languageName: 'Kiswahili (Swahili)',
      category: 'kenyan',
      audience: 'adult',
      sessionDurationMinutes: 180,
      description: '',
      level: 'Beginner to Intermediate',
      perSessionPriceKes: 1500,
      monthlyPassPriceKes: 9600,
      jitsiRoomName: 'LughaSmart-Kiswahili-Adult-3Hr',
      pdfTitle: 'Kiswahili_Adult_Immersion_Workbook.pdf',
      tutorName: currentUser.fullName,
      lessonsCount: 12,
      modules: [],
    };

  const resetCourseEditor = (audience: 'adult' | 'children' = 'adult') => {
    setEditingCourseObj(null);
    setCourseForm(createCourseFormState(audience));
    setCourseNotice(null);
  };

  const handleEditCourseSelect = (course: Course) => {
    setEditingCourseObj(course);
    setCourseForm(editCourseToFormState(course));
    setCourseNotice(`Editing "${course.title}" (${course.languageName}).`);
  };

  const handleCourseFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!onSaveCourse || !courseForm.title.trim() || !courseForm.languageName.trim()) return;

    const slug = courseForm.languageName
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '');

    const payload: Omit<Course, 'id'> & { id?: string } = {
      id: courseForm.id,
      title: courseForm.title.trim(),
      languageName: courseForm.languageName.trim(),
      category: courseForm.category,
      audience: courseForm.audience,
      sessionDurationMinutes:
        courseForm.audience === 'children' ? 60 : courseForm.sessionDurationMinutes,
      level: courseForm.level.trim() || 'Beginner to Intermediate',
      perSessionPriceKes: Math.max(0, Number(courseForm.perSessionPriceKes) || 0),
      monthlyPassPriceKes: Math.max(0, Number(courseForm.monthlyPassPriceKes) || 0),
      jitsiRoomName:
        courseForm.jitsiRoomName.trim() ||
        `lughasmart-${slug || 'course'}-${courseForm.audience}`,
      pdfTitle:
        courseForm.pdfTitle.trim() ||
        `${courseForm.languageName.trim()} Learner Workbook.pdf`,
      lessonsCount: Math.max(1, Number(courseForm.lessonsCount) || 10),
      imageUrl: courseForm.imageUrl.trim(),
      description: courseForm.description.trim(),
      tutorUid: editingCourseObj?.tutorUid || currentUser.uid,
      tutorName: editingCourseObj?.tutorName || currentUser.fullName,
      modules: editingCourseObj?.modules ?? [],
    };

    setCourseSaving(true);
    try {
      await onSaveCourse(payload);
      playAudioChime('success');
      setCourseNotice(
        courseForm.id
          ? `Updated course "${payload.title}" in the database.`
          : `Added course "${payload.title}" to the database.`
      );
      if (!courseForm.id) {
        setCourseForm(createCourseFormState(courseForm.audience));
      }
    } finally {
      setCourseSaving(false);
    }
  };

  const handleCourseDeleteClick = async (course: Course) => {
    if (!onDeleteCourse) return;
    const confirmed = window.confirm(
      `Delete "${course.title}" (${course.languageName})? This will remove it from the catalog.`
    );
    if (!confirmed) return;

    if (courseForm.id === course.id) {
      resetCourseEditor(course.audience);
    }
    setCourseSaving(true);
    try {
      await onDeleteCourse(course.id);
      playAudioChime('success');
      setCourseNotice(`Deleted course "${course.title}".`);
    } finally {
      setCourseSaving(false);
    }
  };

  const visibleCourses = courses.filter((c) => {
    const q = courseSearch.trim().toLowerCase();
    if (!q) return true;
    return (
      c.title.toLowerCase().includes(q) ||
      c.languageName.toLowerCase().includes(q) ||
      c.category.toLowerCase().includes(q) ||
      c.audience.toLowerCase().includes(q)
    );
  });

  const handleVerifyEnrollmentAction = async (
    enrollmentId: string,
    status: 'completed' | 'revoked'
  ) => {
    onVerifyEnrollment(enrollmentId, status);
    try {
      await fetch('/api/tutor/verify-payment', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          enrollment_id: enrollmentId,
          action: status === 'completed' ? 'verify' : 'revoke',
          notes:
            status === 'completed'
              ? 'Payment verified in TutorWorkspace.'
              : 'Access revoked in TutorWorkspace.',
        }),
      });
    } catch {}
  };

  const handleTestAccessToggle = async (uid: string) => {
    setTestAccessBusyUid(uid);
    setTestAccessNotice('');
    setTestAccessNoticeIsError(false);
    try {
      const updatedUser = await onToggleTestAccess(uid);
      setTestAccessNotice(
        updatedUser.hasTestAccess
          ? `Full-course test access enabled for ${updatedUser.fullName}. Ask the student to reload the app.`
          : `Test access removed for ${updatedUser.fullName}.`
      );
    } catch (error) {
      setTestAccessNotice(
        error instanceof Error ? error.message : 'Unable to update student test access.'
      );
      setTestAccessNoticeIsError(true);
    } finally {
      setTestAccessBusyUid(null);
    }
  };

  const handleTutorCredentialUpdate = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!credentialTargetUid) {
      setCredentialNotice('Choose a tutor account to update.');
      setCredentialNoticeIsError(true);
      return;
    }
    if (!replacementTutorPassword && !generateReplacementPin) {
      setCredentialNotice('Enter a new password or choose to generate a new security PIN.');
      setCredentialNoticeIsError(true);
      return;
    }
    if (replacementTutorPassword && replacementTutorPassword.length < 12) {
      setCredentialNotice('A replacement password must contain at least 12 characters.');
      setCredentialNoticeIsError(true);
      return;
    }

    setCredentialBusy(true);
    setCredentialNotice('');
    setCredentialNoticeIsError(false);
    setCredentialResult(null);
    try {
      const result = await onUpdateTutorCredentials({
        targetUid: credentialTargetUid,
        adminPassword: adminCurrentPassword,
        adminPin: adminCurrentPin,
        newPassword: replacementTutorPassword,
        generatePin: generateReplacementPin,
      });
      setCredentialResult(result);
      setCredentialNotice(
        `Credentials updated for ${result.targetName}. Existing sessions for that account were signed out.`
      );
      setAdminCurrentPassword('');
      setAdminCurrentPin('');
      setReplacementTutorPassword('');
    } catch (error) {
      setCredentialNotice(
        error instanceof Error ? error.message : 'Unable to update tutor credentials.'
      );
      setCredentialNoticeIsError(true);
    } finally {
      setCredentialBusy(false);
    }
  };

  const handleCreateLiveSession = async (e: React.FormEvent) => {
    e.preventDefault();
    const course = resolveCourseForId(sessCourseId);
    setIsPublishingSession(true);
    setSessNotice(null);
    try {
      await onAddOrUpdateLiveSession({
        courseId: course.id,
        languageName: course.languageName,
        audience: course.audience,
        sessionDate: sessDate,
        startTimeEat: sessStart.trim() || '18:00 EAT',
        endTimeEat: sessEnd.trim() || (course.audience === 'adult' ? '21:00 EAT' : '11:00 EAT'),
        topic: sessTopic.trim() || `${course.languageName} Daily Live Class`,
        jitsiRoomUrl: `https://meet.jit.si/${course.jitsiRoomName}`,
        status: 'scheduled',
        tutorName: currentUser.fullName,
      });
      setSessTopic('');
      playAudioChime('success');
      setSessNoticeIsError(false);
      setSessNotice(`Daily live session published for ${sessDate}.`);
    } catch (error) {
      setSessNoticeIsError(true);
      setSessNotice(
        error instanceof Error ? error.message : 'Unable to publish the live session.'
      );
    } finally {
      setIsPublishingSession(false);
    }
  };

  const updateLiveSessionStatus = async (
    sessionId: string,
    status: DailyLiveSession['status']
  ) => {
    setSessNotice(null);
    try {
      await onUpdateSessionStatus(sessionId, status);
      setSessNoticeIsError(false);
      setSessNotice('Live session status updated.');
    } catch (error) {
      setSessNoticeIsError(true);
      setSessNotice(
        error instanceof Error ? error.message : 'Unable to update live session status.'
      );
    }
  };

  const handleTutorJoined = (sessionId: string) => {
    void updateLiveSessionStatus(sessionId, 'live_now');
  };

  const handleSaveAttendance = async () => {
    const records = attendanceRoster.map((student) => ({
      enrollment_id: String(student.enrollment_id ?? ''),
      status: String(student.attendance_status ?? ''),
    }));
    if (records.some((record) => !record.enrollment_id || !['present', 'absent'].includes(record.status))) {
      setAttendanceNotice('Mark each student present or absent before saving attendance.');
      return;
    }

    setAttendanceSaving(true);
    setAttendanceNotice('');
    try {
      const response = await fetch('/api/tutor/attendance', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ session_id: attendanceSessionId, records }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Unable to save class attendance.');
      setAttendanceNotice('Attendance saved.');
    } catch (error) {
      setAttendanceNotice(
        error instanceof Error ? error.message : 'Unable to save class attendance.'
      );
    } finally {
      setAttendanceSaving(false);
    }
  };

  const handleUpdateMakeup = async (
    creditId: string,
    action: 'schedule' | 'complete'
  ) => {
    setMakeupBusyId(creditId);
    setAttendanceNotice('');
    try {
      const selectedSessionId = makeupSessionByCredit[creditId] || '';
      const response = await fetch('/api/tutor/makeups/update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          credit_id: creditId,
          action,
          makeup_session_id: selectedSessionId,
        }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Unable to update make-up request.');
      setMakeupRequests((previous) =>
        action === 'complete'
          ? previous.filter((request) => String(request.credit_id) !== creditId)
          : previous.map((request) =>
              String(request.credit_id) === creditId
                ? {
                    ...request,
                    makeup_status: 'scheduled',
                    makeup_session_id: selectedSessionId,
                  }
                : request
            )
      );
      setAttendanceNotice(
        action === 'complete' ? 'Make-up credit marked used.' : 'Make-up class scheduled.'
      );
    } catch (error) {
      setAttendanceNotice(
        error instanceof Error ? error.message : 'Unable to update make-up request.'
      );
    } finally {
      setMakeupBusyId(null);
    }
  };

  const handlePublishWordGameItem = async (event: React.FormEvent) => {
    event.preventDefault();
    const targetWord = wordGameTarget.trim();
    const englishTranslation = wordGameTranslation.trim();
    if (!wordGameCourseId || !targetWord || !englishTranslation || !wordGameLangCode.trim()) {
      setWordGameNotice('Choose a children’s course and enter the word, meaning, and language code.');
      setWordGameNoticeIsError(true);
      return;
    }

    setWordGameSaving(true);
    setWordGameNotice('');
    setWordGameNoticeIsError(false);
    try {
      const response = await fetch('/api/tutor/word-games', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          course_id: wordGameCourseId,
          target_word: targetWord,
          english_translation: englishTranslation,
          clue: wordGameClue.trim(),
          lang_code: wordGameLangCode.trim(),
          audio_material_id: wordGameAudioId || null,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data?.item) {
        throw new Error(data?.error || 'Unable to add this word to the game.');
      }
      setWordGameItems((previous) => [...previous, data.item as TutorWordGameItem]);
      setWordGameTarget('');
      setWordGameTranslation('');
      setWordGameClue('');
      setWordGameAudioId('');
      setWordGameNotice('Word added to this course’s children’s game.');
      setWordGameNoticeIsError(false);
    } catch (error) {
      setWordGameNotice(
        error instanceof Error ? error.message : 'Unable to add this word to the game.'
      );
      setWordGameNoticeIsError(true);
    } finally {
      setWordGameSaving(false);
    }
  };

  const handleDeleteWordGameItem = async (itemId: string) => {
    if (!window.confirm('Remove this word from the children’s course game?')) return;
    setWordGameBusyId(itemId);
    setWordGameNotice('');
    setWordGameNoticeIsError(false);
    try {
      const response = await fetch('/api/tutor/word-games/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item_id: itemId }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data?.error || 'Unable to remove the game word.');
      setWordGameItems((previous) =>
        previous.filter((item) => String(item.id) !== itemId)
      );
      setWordGameNotice('Word removed from the course game.');
      setWordGameNoticeIsError(false);
    } catch (error) {
      setWordGameNotice(
        error instanceof Error ? error.message : 'Unable to remove the game word.'
      );
      setWordGameNoticeIsError(true);
    } finally {
      setWordGameBusyId(null);
    }
  };

  const openEmailComposer = (target: Enrollment | 'all_course') => {
    setEmailTarget(target);
    if (target === 'all_course') {
      const c = resolveCourseForId(emailCourseId);
      setEmailSubject(`Class Time Update: ${c.languageName} Live Jitsi Session`);
      setEmailBody(
        `Hello! Your ${c.languageName} live session will be held at ${emailClassTime} via Jitsi: https://meet.jit.si/${c.jitsiRoomName}`
      );
    } else {
      const c = resolveCourseForId(target.courseId);
      const student = userById.get(target.studentUid);
      const studentName = student?.fullName || target.studentName;
      const jitsiUrl = target.jitsiRoomUrl || `https://meet.jit.si/${c.jitsiRoomName}`;
      setEmailCourseId(target.courseId);
      setEmailSubject(`Class Time Update for ${c.languageName}`);
      setEmailBody(
        `Hello ${studentName}, your ${c.languageName} live session is scheduled for ${emailClassTime}. Join on Jitsi: ${jitsiUrl}`
      );
    }
  };

  const handleDispatchEmail = (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailTarget || !emailSubject.trim() || !emailBody.trim()) return;

    if (emailTarget === 'all_course') {
      const recipients = enrollments.filter(
        (enr) => enr.courseId === emailCourseId && enr.paymentStatus === 'completed'
      );
      const course = resolveCourseForId(emailCourseId);
      recipients.forEach((enr) => {
        const student = userById.get(enr.studentUid);
        onSendClassEmail({
          courseId: course.id,
          languageName: course.languageName,
          recipientEmail: student?.email || enr.studentEmail,
          recipientName: student?.fullName || enr.studentName,
          subject: emailSubject.trim(),
          messageBody: emailBody.trim(),
          classTimeInfo: emailClassTime.trim(),
          sentByName: currentUser.fullName,
        });
      });
      setEmailSentBanner(`Sent class time email update to ${recipients.length} enrolled student(s).`);
    } else {
      const course = resolveCourseForId(emailTarget.courseId);
      const student = userById.get(emailTarget.studentUid);
      onSendClassEmail({
        courseId: course.id,
        languageName: course.languageName,
        recipientEmail: student?.email || emailTarget.studentEmail,
        recipientName: student?.fullName || emailTarget.studentName,
        subject: emailSubject.trim(),
        messageBody: emailBody.trim(),
        classTimeInfo: emailClassTime.trim(),
        sentByName: currentUser.fullName,
      });
      setEmailSentBanner(
        `Class time email sent to ${student?.fullName || emailTarget.studentName} (${
          student?.email || emailTarget.studentEmail
        }).`
      );
    }

    setEmailTarget(null);
    playAudioChime('success');
    setTimeout(() => setEmailSentBanner(null), 4000);
  };

  const filteredTransactions = enrollments.filter(
    (e) =>
      !e.isTestAccess &&
      (reportDateFilter === 'all' || e.enrolledAt.startsWith(reportDateFilter))
  );
  const completedTx = filteredTransactions.filter((e) => e.paymentStatus === 'completed');
  const gameAudioMaterials = materials.filter(
    (material) =>
      material.courseId === wordGameCourseId &&
      material.materialType === 'audio' &&
      Boolean(material.mediaUrl)
  );
  const totalRevenueKes = completedTx.reduce((sum, e) => sum + Number(e.amountKes || 0), 0);
  const mpesaTotalKes = completedTx
    .filter((e) => e.paymentMethod === 'mpesa')
    .reduce((sum, e) => sum + Number(e.amountKes || 0), 0);
  const visaTotalKes = completedTx
    .filter((e) => e.paymentMethod === 'visa')
    .reduce((sum, e) => sum + Number(e.amountKes || 0), 0);

  const handleExportCsv = () => {
    const header = [
      'Date',
      'TransactionRef',
      'StudentName',
      'StudentEmail',
      'Language',
      'PlanType',
      'PaymentMethod',
      'AmountKES',
      'Status',
    ];
    const rows = filteredTransactions.map((e) => {
      const student = userById.get(e.studentUid);
      const course = resolveCourseForId(e.courseId);
      return [
        e.enrolledAt,
        e.transactionRef,
        `"${(student?.fullName || e.studentName).replace(/"/g, '""')}"`,
        student?.email || e.studentEmail,
        `"${(course.languageName || e.languageName).replace(/"/g, '""')}"`,
        e.planType,
        e.paymentMethod,
        String(e.amountKes),
        e.paymentStatus,
      ];
    });
    const csv = [header.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `LughaSmart_Transactions_${reportDateFilter}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImageFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setMatFileName(file.name);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setMatUrl(reader.result);
      }
    };
    reader.readAsDataURL(file);
  };

  const handleMaterialFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0] ?? null;
    setMatFile(file);
    setMatFileName(file?.name ?? '');
    setMatNotice(null);
    setMatNoticeIsError(false);
  };

  const handlePublishMaterial = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!matTitle.trim()) {
      setMatNotice('Enter a title for this resource.');
      setMatNoticeIsError(true);
      return;
    }
    if (matType !== 'image' && !matFile) {
      setMatNotice(`Choose a ${matType === 'pdf' ? 'PDF' : 'audio'} file to upload.`);
      setMatNoticeIsError(true);
      return;
    }

    const course = resolveCourseForId(matCourseId);
    const finalFileName = matFile?.name || matFileName.trim() || `${matType}_resource`;
    const finalMediaUrl =
      matType === 'image'
        ? matUrl.trim() || '/public/assets/curriculum/LughaSmart_System_Design___Proposal.pdf'
        : '';

    setIsPublishingMaterial(true);
    setMatNotice(null);
    setMatNoticeIsError(false);
    try {
      await onAddMaterial(
        {
          courseId: course.id,
          languageName: course.languageName,
          materialType: matType,
          title: matTitle.trim(),
          description: matDesc.trim() || `Shared for ${course.languageName} learners.`,
          fileName: finalFileName,
          mediaUrl: finalMediaUrl,
          tutorUid: currentUser.uid,
          tutorName: currentUser.fullName,
        },
        matFile ?? undefined
      );

      let successMessage = `Published ${matType.toUpperCase()} resource to enrolled students.`;
      if (matType === 'pdf') {
        try {
          const response = await fetch('/api/tutor/curriculum/update-pdf', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
            },
            body: JSON.stringify({
              course_id: course.id,
              pdf_name: finalFileName,
              notes: matDesc.trim() || matTitle.trim(),
            }),
          });
          if (!response.ok) {
            successMessage += ' The course PDF title could not be updated.';
          }
        } catch {
          successMessage += ' The course PDF title could not be updated.';
        }
      }

      setMatTitle('');
      setMatDesc('');
      setMatFile(null);
      setMatFileInputKey((key) => key + 1);
      setMatFileName(matType === 'image' ? 'visual_explanation_card.jpg' : '');
      playAudioChime('success');
      setMatNotice(successMessage);
      setTimeout(() => setMatNotice(null), 5000);
    } catch (error) {
      setMatNoticeIsError(true);
      setMatNotice(
        error instanceof Error ? error.message : 'The resource could not be uploaded.'
      );
    } finally {
      setIsPublishingMaterial(false);
    }
  };

  const handlePublishTest = async (e: React.FormEvent) => {
    e.preventDefault();
    if (
      isPublishingTest ||
      !testTitle.trim() ||
      !qPrompt.trim() ||
      !optA.trim() ||
      !optB.trim()
    ) {
      return;
    }
    const course = resolveCourseForId(testCourseId);
    const options = [optA.trim(), optB.trim(), optC.trim()].filter(Boolean);

    setIsPublishingTest(true);
    setTestNotice(null);
    setTestNoticeIsError(false);
    try {
      await onCreateTest({
        courseId: course.id,
        languageName: course.languageName,
        audience: course.audience,
        title: testTitle.trim(),
        description: `Tutor-published assessment for ${course.languageName}`,
        tutorUid: currentUser.uid,
        questions: [
          {
            id: `q-${Date.now()}`,
            prompt: qPrompt.trim(),
            options,
            correctIndex: Math.min(correctIdx, options.length - 1),
          },
        ],
      });

      setTestTitle('');
      setQPrompt('');
      setOptA('');
      setOptB('');
      setOptC('');
      playAudioChime('success');
      setTestNotice(`Test published to ${course.languageName} students.`);
      setTimeout(() => setTestNotice(null), 3500);
    } catch (error) {
      setTestNoticeIsError(true);
      setTestNotice(
        error instanceof Error ? error.message : 'Unable to publish the test.'
      );
    } finally {
      setIsPublishingTest(false);
    }
  };

  const handleSaveAudioFeedback = async (submissionId: string, feedback: string) => {
    onFeedbackAudio(submissionId, feedback);
    playAudioChime('success');
    try {
      await fetch('/api/tutor/audio-feedback', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          submission_id: submissionId,
          feedback_text: feedback,
        }),
      });
    } catch {}
  };

  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-8 py-10 space-y-8">
      <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 sm:p-8 flex flex-col md:flex-row md:items-center justify-between gap-6">
        <div>
          <div className="text-xs font-semibold text-[#0F6B4B]">
            Tutor & System Administrator · {currentUser.fullName} ({currentUser.email})
          </div>
          <h1 className="font-display text-3xl font-semibold text-[#18181B]">
            Tutor & Admin Operations Console
          </h1>
          <p className="text-sm text-[#52525B] mt-1">
            Manage courses, daily live Jitsi sessions, student Q&A, class-time emails, daily transaction reports, and platform security.
          </p>
        </div>

        <div className="flex items-center gap-6 text-xs shrink-0">
          <div>
            <div className="text-[#71717A]">Courses</div>
            <div className="font-mono text-2xl font-semibold text-[#18181B] tabular-nums">
              {courses.length}
            </div>
          </div>
          <div>
            <div className="text-[#71717A]">Enrolled Students</div>
            <div className="font-mono text-2xl font-semibold text-[#18181B] tabular-nums">
              {enrollments.length}
            </div>
          </div>
          <div>
            <div className="text-[#71717A]">Completed Revenue</div>
            <div className="font-mono text-2xl font-semibold text-[#0F6B4B] tabular-nums">
              KES {totalRevenueKes.toLocaleString()}
            </div>
          </div>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5 p-1.5 bg-[#F3F2EE] border border-[#E5E3DC] rounded-xl w-fit">
        {[
          { id: 'students', label: 'Enrolled Students & Email', icon: Users },
          { id: 'courses', label: `Courses (${courses.length})`, icon: BookOpen },
          { id: 'live_schedule', label: 'Daily Live Sessions', icon: Calendar },
          { id: 'attendance', label: 'Attendance & Make-ups', icon: Check },
          { id: 'word_games', label: 'Children’s Word Games', icon: Gamepad2 },
          { id: 'reports', label: 'Daily Transaction Reports', icon: Receipt },
          { id: 'materials', label: 'Share Images, PDFs & Audio', icon: ImageIcon },
          { id: 'tests', label: 'Create & Share Tests', icon: ClipboardPlus },
          { id: 'qa', label: `Student Q&A (${questions.length})`, icon: MessageSquare },
          { id: 'feedback', label: 'Audio Review & Ratings', icon: Star },
          { id: 'admin_security', label: 'Admin & Security', icon: ShieldCheck },
        ].map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.id}
              onClick={() => setSection(tab.id as typeof section)}
              className={`px-3.5 py-2 rounded-lg text-xs font-medium flex items-center gap-1.5 cursor-pointer ${
                section === tab.id
                  ? 'bg-white text-[#18181B] shadow-2xs font-semibold'
                  : 'text-[#52525B] hover:text-[#18181B]'
              }`}
            >
              <Icon className="w-3.5 h-3.5 text-[#0F6B4B]" />
              <span>{tab.label}</span>
            </button>
          );
        })}
      </div>

      {emailSentBanner && (
        <div className="p-3.5 rounded-xl bg-[#0F6B4B]/10 border border-[#0F6B4B]/30 text-xs text-[#0F6B4B] font-semibold">
          {emailSentBanner}
        </div>
      )}

      {section === 'courses' && (
        <div className="space-y-6">
          {courseNotice && (
            <div className="p-3.5 rounded-xl bg-[#0F6B4B]/10 border border-[#0F6B4B]/30 text-xs text-[#0F6B4B] font-semibold">
              {courseNotice}
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <form
              onSubmit={handleCourseFormSubmit}
              className="lg:col-span-5 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs h-fit"
            >
              <div className="flex items-center justify-between">
                <h2 className="font-display text-xl font-semibold text-[#18181B]">
                  {courseForm.id ? 'Edit Existing Course' : 'Add New Course'}
                </h2>
                {courseForm.id && (
                  <button
                    type="button"
                    onClick={() => resetCourseEditor(courseForm.audience)}
                    className="text-xs font-semibold text-[#0F6B4B] hover:underline cursor-pointer"
                  >
                    + New Course
                  </button>
                )}
              </div>

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Course Title *</label>
                <input
                  type="text"
                  required
                  value={courseForm.title}
                  onChange={(e) => setCourseForm((f) => ({ ...f, title: e.target.value }))}
                  placeholder="e.g. Conversational Kikuyu for Adults"
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Language Name *</label>
                  <input
                    type="text"
                    required
                    value={courseForm.languageName}
                    onChange={(e) =>
                      setCourseForm((f) => ({ ...f, languageName: e.target.value }))
                    }
                    placeholder="e.g. Kikuyu, Dholuo, French"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Category</label>
                  <select
                    value={courseForm.category}
                    onChange={(e) =>
                      setCourseForm((f) => ({
                        ...f,
                        category: e.target.value === 'foreign' ? 'foreign' : 'kenyan',
                      }))
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
                  >
                    <option value="kenyan">Kenyan Local Language</option>
                    <option value="foreign">Foreign / Global Language</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Audience</label>
                  <select
                    value={courseForm.audience}
                    onChange={(e) => {
                      const nextAud = e.target.value === 'children' ? 'children' : 'adult';
                      setCourseForm((f) => ({
                        ...f,
                        audience: nextAud,
                        sessionDurationMinutes: nextAud === 'children' ? 60 : 180,
                      }));
                    }}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
                  >
                    <option value="adult">Adult (3-Hr Live)</option>
                    <option value="children">Children (1-Hr Interactive)</option>
                  </select>
                </div>

                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Level</label>
                  <input
                    type="text"
                    value={courseForm.level}
                    onChange={(e) => setCourseForm((f) => ({ ...f, level: e.target.value }))}
                    placeholder="Beginner to Intermediate"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">
                    Per Session (KES)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={courseForm.perSessionPriceKes}
                    onChange={(e) =>
                      setCourseForm((f) => ({ ...f, perSessionPriceKes: e.target.value }))
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">
                    Monthly Pass (KES)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={courseForm.monthlyPassPriceKes}
                    onChange={(e) =>
                      setCourseForm((f) => ({ ...f, monthlyPassPriceKes: e.target.value }))
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Lessons</label>
                  <input
                    type="number"
                    min={1}
                    value={courseForm.lessonsCount}
                    onChange={(e) =>
                      setCourseForm((f) => ({ ...f, lessonsCount: e.target.value }))
                    }
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Jitsi Room Name</label>
                  <input
                    type="text"
                    value={courseForm.jitsiRoomName}
                    onChange={(e) =>
                      setCourseForm((f) => ({ ...f, jitsiRoomName: e.target.value }))
                    }
                    placeholder="Auto-generated if blank"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>

                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Image URL</label>
                  <input
                    type="text"
                    value={courseForm.imageUrl}
                    onChange={(e) => setCourseForm((f) => ({ ...f, imageUrl: e.target.value }))}
                    placeholder="https://... or /images/..."
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Workbook / PDF Title</label>
                <input
                  type="text"
                  value={courseForm.pdfTitle}
                  onChange={(e) => setCourseForm((f) => ({ ...f, pdfTitle: e.target.value }))}
                  placeholder="e.g. Kikuyu_Learner_Guide.pdf"
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Description</label>
                <textarea
                  rows={3}
                  value={courseForm.description}
                  onChange={(e) => setCourseForm((f) => ({ ...f, description: e.target.value }))}
                  placeholder="Course objectives, topics, and schedule details..."
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="submit"
                  disabled={courseSaving || !onSaveCourse}
                  className="flex-1 py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl disabled:opacity-50 cursor-pointer"
                >
                  {courseSaving
                    ? 'Saving...'
                    : courseForm.id
                    ? 'Save Course Changes'
                    : 'Add Course to Database'}
                </button>
                {courseForm.id && (
                  <button
                    type="button"
                    onClick={() => resetCourseEditor(courseForm.audience)}
                    className="px-4 py-2.5 border border-[#E5E3DC] hover:bg-[#F3F2EE] text-[#3F3F46] font-medium rounded-xl cursor-pointer"
                  >
                    Cancel
                  </button>
                )}
              </div>
            </form>

            <div className="lg:col-span-7 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-[#E5E3DC]">
                <div>
                  <h3 className="font-display text-xl font-semibold text-[#18181B]">
                    Database Courses ({visibleCourses.length})
                  </h3>
                  <p className="text-xs text-[#52525B]">
                    Click Edit to load any course into the form or Delete to remove unneeded courses.
                  </p>
                </div>
                <input
                  type="text"
                  value={courseSearch}
                  onChange={(e) => setCourseSearch(e.target.value)}
                  placeholder="Search title or language..."
                  className="px-3 py-2 rounded-xl border border-[#D4D4D8] text-xs w-full sm:w-56"
                />
              </div>

              <div className="divide-y divide-[#E5E3DC]">
                {visibleCourses.length === 0 ? (
                  <p className="py-8 text-center text-xs text-[#71717A]">
                    No courses match your search filter.
                  </p>
                ) : (
                  visibleCourses.map((c) => {
                    const isSelected = courseForm.id === c.id;
                    return (
                      <div
                        key={c.id}
                        className={`py-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs ${
                          isSelected ? 'bg-[#0F6B4B]/5 -mx-3 px-3 rounded-xl' : ''
                        }`}
                      >
                        <div className="space-y-1 min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-sm text-[#18181B]">
                              {c.title}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-[#F3F2EE] text-[#3F3F46] font-medium">
                              {c.languageName}
                            </span>
                            <span className="px-2 py-0.5 rounded-full bg-[#0F6B4B]/10 text-[#0F6B4B] font-semibold">
                              {c.audience === 'adult' ? 'Adult 3-Hr' : 'Children 1-Hr'}
                            </span>
                          </div>
                          {c.description && (
                            <p className="text-[#52525B] line-clamp-2">{c.description}</p>
                          )}
                          <div className="font-mono text-[11px] text-[#71717A]">
                            Session: KES {c.perSessionPriceKes.toLocaleString()} · Monthly: KES{' '}
                            {c.monthlyPassPriceKes.toLocaleString()} · {c.lessonsCount} lessons
                          </div>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => handleEditCourseSelect(c)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#E5E3DC] hover:bg-[#F3F2EE] text-[#18181B] rounded-lg font-semibold cursor-pointer"
                          >
                            <Pencil className="w-3.5 h-3.5 text-[#0F6B4B]" />
                            <span>Edit</span>
                          </button>
                          <button
                            type="button"
                            disabled={courseSaving || !onDeleteCourse}
                            onClick={() => handleCourseDeleteClick(c)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 border border-red-200 hover:bg-red-50 text-red-600 rounded-lg font-semibold disabled:opacity-50 cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span>Delete</span>
                          </button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {section === 'students' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-[#E5E3DC]">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#18181B]">
                  Enrolled Students & Module Coverage
                </h2>
                <p className="text-xs text-[#52525B]">
                  View enrolled learners, send individual or cohort class-time emails, and manage access.
                </p>
              </div>
              <div className="flex items-center gap-2">
                <select
                  value={emailCourseId}
                  onChange={(e) => setEmailCourseId(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-[#D4D4D8] text-xs bg-white"
                >
                  {courses.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.languageName} ({c.audience === 'adult' ? '3-Hr' : '1-Hr'})
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => openEmailComposer('all_course')}
                  className="px-3.5 py-2 bg-[#0F6B4B] hover:bg-[#0B533A] text-white rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer whitespace-nowrap"
                >
                  <Mail className="w-3.5 h-3.5" />
                  <span>Email Course Students</span>
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E3DC] text-[#71717A]">
                    <th className="py-3 px-4 font-semibold">Student & Email</th>
                    <th className="py-3 px-4 font-semibold">Language & Track</th>
                    <th className="py-3 px-4 font-semibold">Pass & Payment</th>
                    <th className="py-3 px-4 font-semibold">Modules Covered</th>
                    <th className="py-3 px-4 font-semibold">Test Avg</th>
                    <th className="py-3 px-4 font-semibold text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E3DC]">
                  {enrollments.map((enr) => {
                    const course = resolveCourseForId(enr.courseId);
                    const student = userById.get(enr.studentUid);
                    const studentName = student?.fullName || enr.studentName;
                    const studentEmail = student?.email || enr.studentEmail;
                    const totalMods = Math.max(1, course.modules?.length || enr.totalModules || 4);
                    const covered = enr.completedModuleIds?.length ?? enr.modulesCompletedCount ?? 0;
                    const jitsiUrl = enr.jitsiRoomUrl || `https://meet.jit.si/${course.jitsiRoomName}`;
                    return (
                      <tr key={enr.id}>
                        <td className="py-4 px-4">
                          <div className="font-semibold text-[#18181B]">{studentName}</div>
                          <div className="font-mono text-[11px] text-[#52525B]">{studentEmail}</div>
                          {enr.isTestAccess && (
                            <div className="text-[10px] font-bold uppercase text-amber-700">
                              Test account · no payment
                            </div>
                          )}
                          <div className="text-[11px] text-[#71717A]">
                            {enr.isReadyForClass ? 'Ready in live queue' : 'Offline'}
                          </div>
                        </td>
                        <td className="py-4 px-4">
                          <div className="font-semibold text-[#18181B]">{course.languageName}</div>
                          <div className="text-[11px] text-[#52525B]">
                            {course.audience === 'adult' ? 'Adult 3-Hr Live' : 'Children 1-Hr Interactive'}
                          </div>
                        </td>
                        <td className="py-4 px-4">
                          {enr.isTestAccess ? (
                            <div className="font-semibold text-amber-700">TEST ACCESS · not billed</div>
                          ) : (
                            <>
                              <div className="font-semibold text-[#0F6B4B]">
                                {enr.planType === 'monthly_pass' ? '30-Day Course Pass' : 'Per-Session'}
                              </div>
                              <div className="font-mono text-[11px] text-[#52525B] tabular-nums">
                                {enr.paymentMethod.toUpperCase()} · KES{' '}
                                {Number(enr.amountKes || 0).toLocaleString()}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="py-4 px-4 font-mono tabular-nums">
                          <span className="font-semibold text-[#18181B]">
                            {covered} / {totalMods}
                          </span>{' '}
                          <span className="text-[#71717A]">
                            ({Math.round((covered / totalMods) * 100)}%)
                          </span>
                        </td>
                        <td className="py-4 px-4 font-mono font-semibold text-[#0F6B4B] tabular-nums">
                          {Number(enr.testScoreAvg || 0)}%
                        </td>
                        <td className="py-4 px-4 text-right space-x-2 whitespace-nowrap">
                          <button
                            onClick={() => openEmailComposer(enr)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 border border-[#E5E3DC] hover:bg-[#F3F2EE] text-[#18181B] rounded-lg font-semibold cursor-pointer"
                          >
                            <Mail className="w-3.5 h-3.5 text-[#0F6B4B]" />
                            <span>Email Time</span>
                          </button>
                          <a
                            href={jitsiUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0F6B4B] text-white rounded-lg font-semibold"
                          >
                            <Video className="w-3.5 h-3.5" />
                            <span>Jitsi</span>
                          </a>
                          {enr.isTestAccess ? (
                            <span className="text-[10px] text-amber-700 font-semibold">
                              Manage in Admin &amp; Security
                            </span>
                          ) : enr.paymentStatus === 'completed' ? (
                            <button
                              onClick={() => handleVerifyEnrollmentAction(enr.id, 'revoked')}
                              title="Revoke access"
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-[#E5E3DC] hover:bg-red-50 text-[#52525B] hover:text-red-600 rounded-lg cursor-pointer"
                            >
                              <Ban className="w-3.5 h-3.5" />
                            </button>
                          ) : (
                            <button
                              onClick={() => handleVerifyEnrollmentAction(enr.id, 'completed')}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 bg-[#0F6B4B] text-white rounded-lg cursor-pointer"
                            >
                              <Check className="w-3.5 h-3.5" />
                              <span>Verify</span>
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {emailTarget && (
            <form
              onSubmit={handleDispatchEmail}
              className="bg-white border border-[#0F6B4B] rounded-2xl p-6 space-y-4 text-xs"
            >
              <div className="flex items-center justify-between">
                <h3 className="font-display text-xl font-semibold text-[#18181B]">
                  {emailTarget === 'all_course'
                    ? 'Send Class-Time Email to Enrolled Cohort'
                    : `Send Class-Time Email to ${
                        userById.get(emailTarget.studentUid)?.fullName || emailTarget.studentName
                      } (${userById.get(emailTarget.studentUid)?.email || emailTarget.studentEmail})`}
                </h3>
                <button
                  type="button"
                  onClick={() => setEmailTarget(null)}
                  className="text-[#52525B] hover:text-[#18181B] cursor-pointer"
                >
                  Cancel
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Email Subject</label>
                  <input
                    type="text"
                    value={emailSubject}
                    onChange={(e) => setEmailSubject(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">
                    Scheduled Class Date & Time
                  </label>
                  <input
                    type="text"
                    value={emailClassTime}
                    onChange={(e) => setEmailClassTime(e.target.value)}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>
              </div>

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Message</label>
                <textarea
                  rows={3}
                  value={emailBody}
                  onChange={(e) => setEmailBody(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div className="flex items-center gap-3">
                <button
                  type="submit"
                  className="px-5 py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl flex items-center gap-1.5 cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Send Class Update Email</span>
                </button>
                {emailTarget !== 'all_course' && (
                  <a
                    href={`mailto:${
                      userById.get(emailTarget.studentUid)?.email || emailTarget.studentEmail
                    }?subject=${encodeURIComponent(emailSubject)}&body=${encodeURIComponent(
                      emailBody
                    )}`}
                    className="px-4 py-2.5 border border-[#E5E3DC] hover:bg-[#F3F2EE] text-[#18181B] font-medium rounded-xl"
                  >
                    Open in Mail Client
                  </a>
                )}
              </div>
            </form>
          )}

          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-3">
            <h3 className="font-display text-lg font-semibold text-[#18181B]">
              Recent Class-Time Emails Sent ({emailNotifications.length})
            </h3>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {emailNotifications.slice(0, 6).map((mail) => (
                <div
                  key={mail.id}
                  className="p-3.5 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] text-xs space-y-1"
                >
                  <div className="flex justify-between text-[11px] text-[#71717A]">
                    <span>
                      To: <strong className="text-[#18181B]">{mail.recipientEmail}</strong>
                    </span>
                    <span className="font-mono">{mail.sentAt}</span>
                  </div>
                  <div className="font-semibold text-[#0F6B4B]">{mail.subject}</div>
                  <div className="text-[#52525B] line-clamp-2">{mail.messageBody}</div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {section === 'live_schedule' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <form
            onSubmit={handleCreateLiveSession}
            className="lg:col-span-5 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs h-fit"
          >
            <h2 className="font-display text-xl font-semibold text-[#18181B]">
              Post Daily Live Session Schedule
            </h2>
            <p className="text-[#52525B]">
              Publish or update daily live Jitsi classes. Enrolled students see updates immediately.
            </p>

            {sessNotice && (
              <div
                role={sessNoticeIsError ? 'alert' : 'status'}
                className={`p-3 rounded-xl border font-semibold ${
                  sessNoticeIsError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                }`}
              >
                {sessNotice}
              </div>
            )}

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Course</label>
              <select
                value={sessCourseId}
                onChange={(e) => {
                  const id = e.target.value;
                  setSessCourseId(id);
                  const found = courseById.get(id);
                  if (found) {
                    setSessStart(found.audience === 'adult' ? '18:00 EAT' : '10:00 EAT');
                    setSessEnd(found.audience === 'adult' ? '21:00 EAT' : '11:00 EAT');
                  }
                }}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.languageName} — {c.audience === 'adult' ? 'Adult 3-Hr' : 'Children 1-Hr'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Session Date</label>
              <input
                type="date"
                value={sessDate}
                onChange={(e) => setSessDate(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
              />
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Start Time</label>
                <input
                  type="text"
                  value={sessStart}
                  onChange={(e) => setSessStart(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                />
              </div>
              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">End Time</label>
                <input
                  type="text"
                  value={sessEnd}
                  onChange={(e) => setSessEnd(e.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                />
              </div>
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Today’s Lesson Topic</label>
              <input
                type="text"
                value={sessTopic}
                onChange={(e) => setSessTopic(e.target.value)}
                placeholder="e.g. Conversational Greetings & Pronunciation Lab"
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            <button
              type="submit"
              disabled={isPublishingSession}
              className="w-full py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl disabled:opacity-50 cursor-pointer"
            >
              {isPublishingSession ? 'Publishing...' : 'Publish Daily Live Session'}
            </button>
          </form>

          <div className="lg:col-span-7 space-y-4">
            {activeTutorMeeting && (
              <section className="bg-white border border-[#0F6B4B]/30 rounded-2xl overflow-hidden">
                <div className="px-5 py-3 border-b border-[#E5E3DC] flex items-center justify-between gap-3 text-xs">
                  <div>
                    <div className="font-semibold text-[#0F6B4B]">
                      Hosting {activeTutorMeeting.languageName}: {activeTutorMeeting.topic}
                    </div>
                    <div className="text-[#71717A] mt-1">
                      You joined as {currentUser.fullName}. Start the room before students join.
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setActiveTutorMeeting(null)}
                    className="text-[#52525B] hover:text-[#18181B] font-medium cursor-pointer"
                  >
                    Close Room
                  </button>
                </div>
                <JitsiMeeting
                  roomUrl={activeTutorMeeting.jitsiRoomUrl}
                  displayName={currentUser.fullName}
                  onJoined={() => handleTutorJoined(activeTutorMeeting.id)}
                />
              </section>
            )}
            <h3 className="font-display text-xl font-semibold text-[#18181B]">
              Active Daily Live Sessions ({liveSessions.length})
            </h3>
            {liveSessions.map((sess) => {
              const course = resolveCourseForId(sess.courseId);
              return (
                <div
                  key={sess.id}
                  className="bg-white border border-[#E5E3DC] rounded-2xl p-5 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs"
                >
                  <div className="space-y-1">
                    <div className="flex items-center gap-2 text-[#52525B]">
                      <span className="font-semibold text-[#0F6B4B]">{course.languageName}</span>
                      <span>·</span>
                      <span className="font-mono">
                        {sess.sessionDate} · {sess.startTimeEat} – {sess.endTimeEat}
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-[#18181B]">{sess.topic}</div>
                    <div className="text-[11px] font-mono text-[#71717A]">{sess.jitsiRoomUrl}</div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <select
                      value={sess.status}
                      onChange={(e) => {
                        void updateLiveSessionStatus(
                          sess.id,
                          e.target.value as DailyLiveSession['status']
                        );
                      }}
                      className="px-2.5 py-1.5 rounded-lg border border-[#D4D4D8] bg-white font-medium"
                    >
                      <option value="scheduled">Scheduled</option>
                      <option value="live_now">Live Now</option>
                      <option value="completed">Completed</option>
                      <option value="cancelled">Cancelled — reschedule</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => setActiveTutorMeeting(sess)}
                      className="px-3 py-1.5 bg-[#0F6B4B] text-white rounded-lg font-semibold cursor-pointer"
                    >
                      {activeTutorMeeting?.id === sess.id ? 'Room Open' : 'Launch as Host'}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {section === 'attendance' && (
        <div className="space-y-6">
          <section className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#18181B]">
                Record class attendance
              </h2>
              <p className="text-sm text-[#52525B] mt-1">
                Mark each active student present or absent after class. The student readiness
                toggle is not an attendance record.
              </p>
            </div>
            {attendanceNotice && (
              <p role="status" className="text-sm text-[#0F6B4B]">
                {attendanceNotice}
              </p>
            )}
            <div>
              <label className="block text-xs font-medium text-[#3F3F46] mb-1">
                Class session
              </label>
              <select
                value={attendanceSessionId}
                onChange={(event) => setAttendanceSessionId(event.target.value)}
                className="w-full sm:max-w-xl px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                <option value="">Select a scheduled session</option>
                {liveSessions.map((session) => (
                  <option key={session.id} value={session.id}>
                    {session.sessionDate} · {session.languageName} · {session.topic}
                    {session.status === 'cancelled' ? ' (cancelled)' : ''}
                  </option>
                ))}
              </select>
            </div>
            {attendanceSessionId && (
              <>
                {selectedAttendanceSession?.status === 'cancelled' ? (
                  <p className="text-sm text-[#B45309]">
                    This class was cancelled. Reschedule it separately; no attendance or make-up
                    credit is recorded for the cancellation.
                  </p>
                ) : selectedAttendanceSession?.status !== 'completed' ? (
                  <p className="text-sm text-[#71717A]">
                    Mark the session completed before recording attendance.
                  </p>
                ) : null}
                {attendanceRoster.length === 0 ? (
                  <p className="text-sm text-[#71717A]">
                    No active enrolled students were found for this course.
                  </p>
                ) : (
                  <div className="overflow-x-auto">
                    <table className="w-full text-left text-sm">
                      <thead>
                        <tr className="border-b border-[#E5E3DC] text-[#71717A]">
                          <th className="py-2 pr-4">Student</th>
                          <th className="py-2 pr-4">Email</th>
                          <th className="py-2">Attendance</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[#E5E3DC]">
                        {attendanceRoster.map((student) => (
                          <tr key={String(student.enrollment_id)}>
                            <td className="py-3 pr-4 font-medium">
                              {String(student.student_name)}
                              {Boolean(student.is_test_access) && (
                                <span className="block text-[10px] uppercase text-amber-700 font-bold">
                                  Test account · no payment
                                </span>
                              )}
                            </td>
                            <td className="py-3 pr-4 text-[#71717A]">
                              {String(student.student_email)}
                            </td>
                            <td className="py-3">
                              <select
                                value={String(student.attendance_status)}
                                disabled={selectedAttendanceSession?.status !== 'completed'}
                                onChange={(event) =>
                                  setAttendanceRoster((previous) =>
                                    previous.map((entry) =>
                                      entry.enrollment_id === student.enrollment_id
                                        ? {
                                            ...entry,
                                            attendance_status: event.target.value,
                                          }
                                        : entry
                                    )
                                  )
                                }
                                className="px-3 py-2 rounded-lg border border-[#D4D4D8] bg-white"
                              >
                                <option value="unmarked">Choose status</option>
                                <option value="present">Present</option>
                                <option value="absent">Absent</option>
                              </select>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
                <button
                  type="button"
                  disabled={
                    attendanceSaving ||
                    attendanceRoster.length === 0 ||
                    selectedAttendanceSession?.status !== 'completed'
                  }
                  onClick={() => void handleSaveAttendance()}
                  className="px-4 py-2.5 bg-[#0F6B4B] text-white text-sm font-semibold rounded-xl disabled:opacity-50"
                >
                  {attendanceSaving ? 'Saving…' : 'Save attendance'}
                </button>
              </>
            )}
          </section>

          <section className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <div>
              <h2 className="font-display text-xl font-semibold text-[#18181B]">
                Monthly make-up requests
              </h2>
              <p className="text-sm text-[#52525B] mt-1">
                Each paid 30-day course period includes one make-up for an absence. A tutor
                cancellation is rescheduled separately and does not use this credit.
              </p>
            </div>
            {makeupRequests.length === 0 ? (
              <p className="text-sm text-[#71717A]">No open make-up requests.</p>
            ) : (
              <div className="space-y-4">
                {makeupRequests.map((request) => {
                  const creditId = String(request.credit_id);
                  const courseId = String(request.course_id);
                  const existingMakeupSessionId = String(
                    request.makeup_session_id ?? ''
                  );
                  const options = liveSessions.filter(
                    (session) =>
                      session.courseId === courseId &&
                      ((session.status === 'scheduled' && session.sessionDate >= todayStr) ||
                        (session.id === existingMakeupSessionId &&
                          session.status === 'completed'))
                  );
                  const selectedId =
                    makeupSessionByCredit[creditId] ??
                    existingMakeupSessionId;
                  const selectedSession = options.find((session) => session.id === selectedId);
                  return (
                    <div
                      key={creditId}
                      className="border-t border-[#E5E3DC] pt-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4"
                    >
                      <div className="text-sm">
                        <p className="font-semibold text-[#18181B]">
                          {String(request.student_name)} · {String(request.course_title)}
                        </p>
                        <p className="text-[#52525B]">
                          Missed: {String(request.missed_topic)} ({String(request.missed_date)})
                        </p>
                        {request.makeup_status === 'scheduled' && (
                          <p className="text-[#0F6B4B] mt-1">
                            Scheduled: {String(request.makeup_topic)} ({String(request.makeup_date)})
                          </p>
                        )}
                      </div>
                      <div className="flex flex-col sm:flex-row gap-2">
                        <select
                          value={selectedId}
                          onChange={(event) =>
                            setMakeupSessionByCredit((previous) => ({
                              ...previous,
                              [creditId]: event.target.value,
                            }))
                          }
                          className="px-3 py-2 rounded-lg border border-[#D4D4D8] bg-white text-sm"
                        >
                          <option value="">Choose same-course class</option>
                          {options.map((session) => (
                            <option key={session.id} value={session.id}>
                              {session.sessionDate} · {session.topic}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          disabled={!selectedId || makeupBusyId === creditId}
                          onClick={() => void handleUpdateMakeup(creditId, 'schedule')}
                          className="px-3 py-2 bg-[#0F6B4B] text-white text-xs font-semibold rounded-lg disabled:opacity-50"
                        >
                          Schedule
                        </button>
                        {request.makeup_status === 'scheduled' && (
                          <button
                            type="button"
                            disabled={
                              selectedSession?.status !== 'completed' ||
                              makeupBusyId === creditId
                            }
                            onClick={() => void handleUpdateMakeup(creditId, 'complete')}
                            className="px-3 py-2 border border-[#0F6B4B] text-[#0F6B4B] text-xs font-semibold rounded-lg disabled:opacity-50"
                          >
                            Mark used
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {section === 'word_games' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <form
            onSubmit={handlePublishWordGameItem}
            className="lg:col-span-5 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs h-fit"
          >
            <div>
              <h2 className="font-display text-xl font-semibold text-[#18181B]">
                Build a Children’s Word Game
              </h2>
              <p className="mt-1 text-[#52525B]">
                Add a word and its English meaning. An audio recording is optional; without one,
                the game uses the device’s speech voice.
              </p>
            </div>

            {wordGameNotice && (
              <div
                role={wordGameNoticeIsError ? 'alert' : 'status'}
                className={`p-3 rounded-xl border font-semibold ${
                  wordGameNoticeIsError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                }`}
              >
                {wordGameNotice}
              </div>
            )}

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Children’s Course</label>
              <select
                value={wordGameCourseId}
                onChange={(event) => {
                  setWordGameCourseId(event.target.value);
                  setWordGameAudioId('');
                }}
                disabled={childrenCourses.length === 0}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                {childrenCourses.map((course) => (
                  <option key={course.id} value={course.id}>
                    {course.languageName} — {course.title}
                  </option>
                ))}
              </select>
              {childrenCourses.length === 0 && (
                <p className="mt-1 text-amber-700">Create a children’s course before adding game words.</p>
              )}
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Word in the target language</label>
              <input
                value={wordGameTarget}
                onChange={(event) => setWordGameTarget(event.target.value)}
                maxLength={120}
                required
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                placeholder="e.g. Simba"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">English meaning</label>
              <input
                value={wordGameTranslation}
                onChange={(event) => setWordGameTranslation(event.target.value)}
                maxLength={120}
                required
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                placeholder="e.g. Lion"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Clue (optional)</label>
              <input
                value={wordGameClue}
                onChange={(event) => setWordGameClue(event.target.value)}
                maxLength={240}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                placeholder="e.g. King of the savanna"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Pronunciation language code</label>
              <input
                value={wordGameLangCode}
                onChange={(event) => setWordGameLangCode(event.target.value)}
                maxLength={20}
                required
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                placeholder="e.g. sw-KE, fr-FR, zh-CN"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">
                Tutor pronunciation recording (optional)
              </label>
              <select
                value={wordGameAudioId}
                onChange={(event) => setWordGameAudioId(event.target.value)}
                disabled={childrenCourses.length === 0}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                <option value="">Use device speech voice</option>
                {gameAudioMaterials.map((material) => (
                  <option key={material.id} value={material.id}>
                    {material.title} — {material.fileName}
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() => {
                  setMatCourseId(wordGameCourseId);
                  setMatType('audio');
                  setMatFile(null);
                  setMatTitle('');
                  setMatDesc('');
                  setSection('materials');
                }}
                disabled={childrenCourses.length === 0 || !wordGameCourseId}
                className="mt-2 text-[#0F6B4B] font-semibold underline disabled:opacity-50"
              >
                Upload a course audio recording
              </button>
              <p className="mt-1 text-[11px] text-[#71717A]">
                Upload the audio under Share Images, PDFs & Audio, then select it here.
              </p>
            </div>

            <button
              type="submit"
              disabled={
                wordGameSaving || childrenCourses.length === 0 || wordGameItems.length >= 30
              }
              className="w-full py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl disabled:opacity-50"
            >
              {wordGameSaving
                ? 'Adding word…'
                : wordGameItems.length >= 30
                  ? 'Course word limit reached'
                  : 'Add word to course game'}
            </button>
          </form>

          <section className="lg:col-span-7 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#18181B]">
                  Course Game Words
                </h2>
                <p className="text-xs text-[#52525B] mt-1">
                  Students with active access to this children’s course can play these words.
                </p>
              </div>
              <span className="text-xs text-[#71717A]">{wordGameItems.length}/30 words</span>
            </div>

            {wordGameLoading ? (
              <div className="rounded-xl border border-dashed border-[#D4D4D8] p-6 text-center text-sm text-[#71717A]">
                Loading course game words…
              </div>
            ) : wordGameItems.length === 0 ? (
              <div className="rounded-xl border border-dashed border-[#D4D4D8] p-6 text-center text-sm text-[#71717A]">
                No custom words yet. Add the first word using the form.
              </div>
            ) : (
              <div className="space-y-2">
                {wordGameItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-start justify-between gap-4 rounded-xl border border-[#E5E3DC] p-4"
                  >
                    <div className="min-w-0">
                      <div className="font-semibold text-sm text-[#18181B]">
                        {item.target_word} <span className="text-[#71717A]">→</span>{' '}
                        {item.english_translation}
                      </div>
                      {item.clue && <p className="text-xs text-[#52525B] mt-1">{item.clue}</p>}
                      <p className="text-[11px] text-[#71717A] mt-1">
                        {item.lang_code} · {item.audio_title || 'Device speech voice'}
                      </p>
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleDeleteWordGameItem(item.id)}
                      disabled={wordGameBusyId === item.id}
                      aria-label={`Remove ${item.target_word}`}
                      className="shrink-0 p-2 text-red-600 hover:bg-red-50 rounded-lg disabled:opacity-50"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      )}

      {section === 'reports' && (
        <div className="space-y-6">
          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-6">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
              <div>
                <h2 className="font-display text-2xl font-semibold text-[#18181B]">
                  Daily Transaction Report
                </h2>
                <p className="text-xs text-[#52525B]">
                  Daily breakdown of M-Pesa and Visa enrollment payments across Per-Session and Monthly Passes.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <input
                  type="date"
                  value={reportDateFilter === 'all' ? todayStr : reportDateFilter}
                  onChange={(e) => setReportDateFilter(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-[#D4D4D8] font-mono"
                />
                <button
                  onClick={() => setReportDateFilter('all')}
                  className={`px-3 py-2 rounded-xl border font-medium cursor-pointer ${
                    reportDateFilter === 'all'
                      ? 'bg-[#0F6B4B] text-white border-[#0F6B4B]'
                      : 'border-[#E5E3DC] text-[#52525B]'
                  }`}
                >
                  All Dates
                </button>
                <button
                  onClick={handleExportCsv}
                  className="px-3.5 py-2 bg-[#18181B] text-white rounded-xl font-semibold flex items-center gap-1.5 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export CSV</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC]">
                <div className="text-xs text-[#71717A]">Total Completed Revenue</div>
                <div className="font-mono text-2xl font-semibold text-[#0F6B4B] tabular-nums mt-1">
                  KES {totalRevenueKes.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC]">
                <div className="text-xs text-[#71717A]">M-Pesa (Kenya)</div>
                <div className="font-mono text-2xl font-semibold text-[#18181B] tabular-nums mt-1">
                  KES {mpesaTotalKes.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC]">
                <div className="text-xs text-[#71717A]">Visa (International)</div>
                <div className="font-mono text-2xl font-semibold text-[#18181B] tabular-nums mt-1">
                  KES {visaTotalKes.toLocaleString()}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC]">
                <div className="text-xs text-[#71717A]">Completed Enrollments</div>
                <div className="font-mono text-2xl font-semibold text-[#18181B] tabular-nums mt-1">
                  {completedTx.length}
                </div>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E3DC] text-[#71717A]">
                    <th className="py-3 px-4 font-semibold">Date</th>
                    <th className="py-3 px-4 font-semibold">Transaction Ref</th>
                    <th className="py-3 px-4 font-semibold">Student</th>
                    <th className="py-3 px-4 font-semibold">Course</th>
                    <th className="py-3 px-4 font-semibold">Plan</th>
                    <th className="py-3 px-4 font-semibold">Method</th>
                    <th className="py-3 px-4 font-semibold">Amount (KES)</th>
                    <th className="py-3 px-4 font-semibold">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E3DC]">
                  {filteredTransactions.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-6 text-center text-[#71717A]">
                        No transactions recorded for {reportDateFilter}.
                      </td>
                    </tr>
                  ) : (
                    filteredTransactions.map((tx) => {
                      const student = userById.get(tx.studentUid);
                      const course = resolveCourseForId(tx.courseId);
                      return (
                        <tr key={tx.id}>
                          <td className="py-3.5 px-4 font-mono">{tx.enrolledAt}</td>
                          <td className="py-3.5 px-4 font-mono font-semibold text-[#18181B]">
                            {tx.transactionRef}
                          </td>
                          <td className="py-3.5 px-4">
                            <div className="font-semibold text-[#18181B]">
                              {student?.fullName || tx.studentName}
                            </div>
                            <div className="text-[11px] text-[#71717A]">
                              {student?.email || tx.studentEmail}
                            </div>
                          </td>
                          <td className="py-3.5 px-4">{course.languageName}</td>
                          <td className="py-3.5 px-4">
                            {tx.planType === 'monthly_pass' ? 'Monthly Pass' : 'Per Session'}
                          </td>
                          <td className="py-3.5 px-4 uppercase font-mono">{tx.paymentMethod}</td>
                          <td className="py-3.5 px-4 font-mono font-semibold tabular-nums">
                            {Number(tx.amountKes || 0).toLocaleString()}
                          </td>
                          <td className="py-3.5 px-4 font-semibold text-[#0F6B4B] capitalize">
                            {tx.paymentStatus}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {section === 'materials' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <form
            onSubmit={handlePublishMaterial}
            className="lg:col-span-5 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs h-fit"
          >
            <h2 className="font-display text-xl font-semibold text-[#18181B]">
              Share Resource with Students
            </h2>

            {matNotice && (
              <div
                className={`p-3 rounded-xl border font-semibold ${
                  matNoticeIsError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                }`}
              >
                {matNotice}
              </div>
            )}

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Resource Type</label>
              <div className="grid grid-cols-3 gap-2">
                {(['image', 'pdf', 'audio'] as const).map((t) => (
                  <button
                    key={t}
                    type="button"
                    onClick={() => {
                      setMatType(t);
                      setMatFile(null);
                    }}
                    className={`py-2 rounded-lg border font-semibold uppercase cursor-pointer ${
                      matType === t
                        ? 'border-[#0F6B4B] bg-[#0F6B4B]/5 text-[#0F6B4B]'
                        : 'border-[#E5E3DC] text-[#52525B]'
                    }`}
                  >
                    {t}
                  </button>
                ))}
              </div>
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Target Course</label>
              <select
                value={matCourseId}
                onChange={(e) => setMatCourseId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.languageName} — {c.audience === 'adult' ? 'Adult 3-Hr' : 'Kids 1-Hr'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Title</label>
              <input
                type="text"
                value={matTitle}
                onChange={(e) => setMatTitle(e.target.value)}
                placeholder="e.g. Market Fruits Visual Explanation"
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            {matType === 'image' && (
              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">
                  Upload Image from Computer (or keep default)
                </label>
                <input
                  key={matFileInputKey}
                  type="file"
                  accept="image/*"
                  onChange={handleImageFileSelect}
                  className="w-full text-xs text-[#52525B]"
                />
              </div>
            )}

            {matType !== 'image' && (
              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">
                  Upload {matType === 'pdf' ? 'PDF' : 'Audio'} File
                </label>
                <input
                  type="file"
                  required
                  accept={
                    matType === 'pdf'
                      ? 'application/pdf,.pdf'
                      : 'audio/*,.mp3,.wav,.ogg,.m4a'
                  }
                  onChange={handleMaterialFileSelect}
                  className="w-full text-xs text-[#52525B]"
                />
                {matFile && (
                  <p className="mt-1 text-[11px] text-[#52525B]">
                    Selected: {matFile.name}
                  </p>
                )}
              </div>
            )}

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">
                {matType === 'audio' ? 'Audio Description / Words Covered' : 'Explanation / Description'}
              </label>
              <textarea
                rows={3}
                value={matDesc}
                onChange={(e) => setMatDesc(e.target.value)}
                placeholder={
                  matType === 'audio'
                    ? 'Describe the words or pronunciation covered in this recording...'
                    : 'Explain what students will learn from this resource...'
                }
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            <button
              type="submit"
              disabled={isPublishingMaterial}
              className="w-full py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl flex items-center justify-center gap-2 disabled:opacity-50 cursor-pointer"
            >
              <FileUp className="w-4 h-4" />
              <span>{isPublishingMaterial ? 'Uploading...' : 'Share with Students'}</span>
            </button>
          </form>

          <div className="lg:col-span-7 space-y-4">
            <h3 className="font-display text-xl font-semibold text-[#18181B]">
              Currently Shared Library ({materials.length})
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              {materials.map((m) => {
                const course = resolveCourseForId(m.courseId);
                return (
                  <div
                    key={m.id}
                    className="bg-white border border-[#E5E3DC] rounded-2xl p-4 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <span className="font-semibold text-[#0F6B4B] uppercase">
                        {m.materialType}
                      </span>
                      <span className="text-[#71717A]">{course.languageName}</span>
                    </div>
                    <div className="font-semibold text-sm text-[#18181B]">{m.title}</div>
                    <p className="text-[#52525B] line-clamp-2">{m.description}</p>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {section === 'tests' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
          <form
            onSubmit={handlePublishTest}
            className="lg:col-span-6 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs"
          >
            <h2 className="font-display text-xl font-semibold text-[#18181B]">
              Create & Share Language Test
            </h2>

            {testNotice && (
              <div
                role={testNoticeIsError ? 'alert' : 'status'}
                className={`p-3 rounded-xl border font-semibold ${
                  testNoticeIsError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                }`}
              >
                {testNotice}
              </div>
            )}

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Course</label>
              <select
                value={testCourseId}
                onChange={(e) => setTestCourseId(e.target.value)}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                {courses.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.languageName} — {c.audience === 'adult' ? 'Adult' : 'Children'}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Test Title</label>
              <input
                type="text"
                value={testTitle}
                onChange={(e) => setTestTitle(e.target.value)}
                placeholder="e.g. Module 3 Vocabulary & Etiquette Quiz"
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Question Prompt</label>
              <input
                type="text"
                value={qPrompt}
                onChange={(e) => setQPrompt(e.target.value)}
                placeholder="e.g. How do you say 'Good morning' in French?"
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                type="text"
                value={optA}
                onChange={(e) => setOptA(e.target.value)}
                placeholder="Option A"
                className="px-3 py-2 rounded-xl border border-[#D4D4D8]"
              />
              <input
                type="text"
                value={optB}
                onChange={(e) => setOptB(e.target.value)}
                placeholder="Option B"
                className="px-3 py-2 rounded-xl border border-[#D4D4D8]"
              />
              <input
                type="text"
                value={optC}
                onChange={(e) => setOptC(e.target.value)}
                placeholder="Option C"
                className="px-3 py-2 rounded-xl border border-[#D4D4D8]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#3F3F46] mb-1">Correct Option</label>
              <select
                value={correctIdx}
                onChange={(e) => setCorrectIdx(Number(e.target.value))}
                className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
              >
                <option value={0}>Option A</option>
                <option value={1}>Option B</option>
                <option value={2}>Option C</option>
              </select>
            </div>

            <button
              type="submit"
              disabled={isPublishingTest}
              className="w-full py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white font-semibold rounded-xl cursor-pointer"
            >
              {isPublishingTest ? 'Publishing…' : 'Publish Test to Students'}
            </button>
          </form>

          <div className="lg:col-span-6 space-y-4">
            <h3 className="font-display text-xl font-semibold text-[#18181B]">
              Published Tests & Word Game Activity
            </h3>
            {tests.map((t) => {
              const course = resolveCourseForId(t.courseId);
              return (
                <div
                  key={t.id}
                  className="bg-white border border-[#E5E3DC] rounded-2xl p-4 text-xs"
                >
                  <div className="font-semibold text-[#0F6B4B]">{course.languageName}</div>
                  <div className="font-semibold text-sm text-[#18181B] mt-0.5">{t.title}</div>
                  <div className="text-[#52525B] mt-1">{t.questions.length} question(s)</div>
                </div>
              );
            })}

            {wordGameScores.length > 0 && (
              <div className="bg-white border border-[#E5E3DC] rounded-2xl p-4 space-y-2 text-xs">
                <div className="font-semibold text-[#B45309]">Children’s Word Game Scores</div>
                {wordGameScores.map((wg) => {
                  const student = userById.get(wg.studentUid);
                  return (
                    <div key={wg.id} className="flex justify-between text-[#3F3F46]">
                      <span>
                        {student?.fullName || wg.studentName} · {wg.courseTitle || wg.languageName}
                        {' · '}{wg.pairsMatched} pairs · {wg.playedAt}
                      </span>
                      <span className="font-mono font-semibold tabular-nums">{wg.score} pts</span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {section === 'qa' && (
        <CourseQAChatbox
          mode="tutor"
          currentUser={currentUser}
          courses={courses}
          questions={questions}
          onReplyQuestion={onReplyQuestion}
        />
      )}

      {section === 'feedback' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-xl font-semibold text-[#18181B] flex items-center gap-2">
              <Volume2 className="w-5 h-5 text-[#0F6B4B]" />
              <span>Student Pronunciation Recordings</span>
            </h2>
            {audioSubmissions.map((sub) => {
              const student = userById.get(sub.studentUid);
              const course = resolveCourseForId(sub.courseId);
              return (
                <div
                  key={sub.id}
                  className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] space-y-2 text-xs"
                >
                  <div className="flex justify-between">
                    <span className="font-semibold text-[#18181B]">
                      {student?.fullName || sub.studentName} ·{' '}
                      {sub.language || course.languageName}
                    </span>
                    <span className="font-mono font-semibold text-[#0F6B4B] tabular-nums">
                      {sub.accuracyScore}%
                    </span>
                  </div>
                  <div className="font-medium text-[#18181B]">"{sub.phrase}"</div>
                  <div className="flex gap-2 pt-1">
                    <input
                      type="text"
                      value={audioNotes[sub.id] ?? sub.tutorFeedback}
                      onChange={(e) => setAudioNotes({ ...audioNotes, [sub.id]: e.target.value })}
                      placeholder="Write pronunciation feedback..."
                      className="flex-1 px-3 py-1.5 rounded-lg border border-[#D4D4D8] bg-white"
                    />
                    <button
                      onClick={() =>
                        handleSaveAudioFeedback(sub.id, audioNotes[sub.id] ?? sub.tutorFeedback)
                      }
                      className="px-3 py-1.5 bg-[#0F6B4B] text-white rounded-lg font-semibold cursor-pointer"
                    >
                      Save
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <h2 className="font-display text-xl font-semibold text-[#18181B] flex items-center gap-2">
              <Star className="w-5 h-5 text-[#B45309]" />
              <span>Student Satisfaction Ratings ({ratings.length})</span>
            </h2>
            {ratings.map((r) => {
              const student = userById.get(r.studentUid);
              const course = resolveCourseForId(r.courseId);
              return (
                <div
                  key={r.id}
                  className="p-4 rounded-xl bg-[#FAFAF8] border border-[#E5E3DC] space-y-1.5 text-xs"
                >
                  <div className="flex justify-between">
                    <span className="font-semibold text-[#18181B]">
                      {student?.fullName || r.studentName} · {course.languageName}
                    </span>
                    <span className="font-mono text-[#B45309]">{'★'.repeat(r.rating)}</span>
                  </div>
                  <div className="text-[#0F6B4B] font-medium">{r.satisfactionLevel}</div>
                  <p className="text-[#3F3F46]">"{r.comment}"</p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {section === 'admin_security' && (
        <div className="space-y-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (
                  !newTutorName.trim() ||
                  !newTutorEmail.includes('@') ||
                  newTutorPass.length < 6 ||
                  newTutorPin.trim().length < 4
                ) {
                  setAdminNotice('Provide full name, valid email, 6+ char password, and 4+ digit PIN.');
                  return;
                }
                onCreateTutorAccount({
                  fullName: newTutorName.trim(),
                  email: newTutorEmail.trim().toLowerCase(),
                  password: newTutorPass,
                  adminPin: newTutorPin.trim(),
                });
                setNewTutorName('');
                setNewTutorEmail('');
                setNewTutorPass('');
                setNewTutorPin('');
                playAudioChime('success');
                setAdminNotice('Authorized new Tutor & Admin account.');
                setTimeout(() => setAdminNotice(null), 4000);
              }}
              className="lg:col-span-5 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4 text-xs h-fit"
            >
              <div className="flex items-center gap-2 text-[#0F6B4B] font-semibold">
                <UserPlus className="w-4 h-4" />
                <span>Admin Provisioning</span>
              </div>
              <h2 className="font-display text-xl font-semibold text-[#18181B]">
                Authorize New Tutor / Admin Account
              </h2>
              <p className="text-[#52525B]">
                Tutor accounts cannot be created from the student registration page. Only an authenticated Admin can authorize staff access.
              </p>

              {adminNotice && (
                <div className="p-3 rounded-xl bg-[#0F6B4B]/10 border border-[#0F6B4B]/30 text-[#0F6B4B] font-semibold">
                  {adminNotice}
                </div>
              )}

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Tutor Full Name</label>
                <input
                  type="text"
                  value={newTutorName}
                  onChange={(e) => setNewTutorName(e.target.value)}
                  placeholder="e.g. Prof. Kamau Njoroge"
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div>
                <label className="block font-medium text-[#3F3F46] mb-1">Staff Email</label>
                <input
                  type="email"
                  value={newTutorEmail}
                  onChange={(e) => setNewTutorEmail(e.target.value)}
                  placeholder="kamau@lughasmart.ac.ke"
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Password</label>
                  <input
                    type="password"
                    value={newTutorPass}
                    onChange={(e) => setNewTutorPass(e.target.value)}
                    placeholder="Min 6 chars"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                  />
                </div>
                <div>
                  <label className="block font-medium text-[#3F3F46] mb-1">Security PIN</label>
                  <input
                    type="password"
                    value={newTutorPin}
                    onChange={(e) => setNewTutorPin(e.target.value)}
                    placeholder="6-digit PIN"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] font-mono"
                  />
                </div>
              </div>

              <button
                type="submit"
                className="w-full py-2.5 bg-[#18181B] hover:bg-[#27272A] text-white font-semibold rounded-xl cursor-pointer"
              >
                Create Tutor Admin Account
              </button>
            </form>

            <div className="lg:col-span-7 bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
              <div>
                <h2 className="font-display text-xl font-semibold text-[#18181B]">
                  Registered Accounts & Access Control ({users.length})
                </h2>
                <p className="text-xs text-[#52525B]">
                  Suspend or restore student accounts to immediately block unauthorized or suspicious logins.
                </p>
                <p className="text-xs text-[#52525B] mt-1">
                  Register a student normally, then grant test access here. Confirm you have the
                  correct account; signup email ownership is not verified automatically. Only one
                  test account can be active. It unlocks all current adult and children’s courses,
                  including live links, without payment; it is excluded from financial reports and
                  can be removed here after testing.
                </p>
              </div>

              {testAccessNotice && (
                <div
                  role={testAccessNoticeIsError ? 'alert' : 'status'}
                  className={`p-3 rounded-xl border text-xs font-semibold ${
                    testAccessNoticeIsError
                      ? 'bg-red-50 border-red-200 text-red-700'
                      : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                  }`}
                >
                  {testAccessNotice}
                </div>
              )}

              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="border-b border-[#E5E3DC] text-[#71717A]">
                      <th className="py-2.5 px-3 font-semibold">User</th>
                      <th className="py-2.5 px-3 font-semibold">Role</th>
                      <th className="py-2.5 px-3 font-semibold">Status</th>
                      <th className="py-2.5 px-3 font-semibold">Course Test Access</th>
                      <th className="py-2.5 px-3 font-semibold text-right">Admin Control</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E5E3DC]">
                    {users.map((u) => (
                      <tr key={u.uid}>
                        <td className="py-3 px-3">
                          <div className="font-semibold text-[#18181B]">{u.fullName}</div>
                          <div className="font-mono text-[11px] text-[#71717A]">{u.email}</div>
                        </td>
                        <td className="py-3 px-3">
                          {u.role === 'tutor' ? (
                            <span className="font-semibold text-[#0F6B4B]">Tutor / Admin</span>
                          ) : (
                            <span className="text-[#52525B]">Student</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {u.isSuspended ? (
                            <span className="text-red-600 font-semibold">Suspended</span>
                          ) : (
                            <span className="text-[#0F6B4B] font-semibold">Active</span>
                          )}
                        </td>
                        <td className="py-3 px-3">
                          {u.role === 'student' ? (
                            <div className="flex flex-col items-start gap-1">
                              {u.hasTestAccess && (
                                <span className="text-[10px] uppercase tracking-wide text-amber-700 font-bold">
                                  Enabled · all courses
                                </span>
                              )}
                              <button
                                type="button"
                                disabled={testAccessBusyUid === u.uid}
                                onClick={() => {
                                  const action = u.hasTestAccess ? 'remove' : 'grant';
                                  const prompt =
                                    action === 'grant'
                                      ? `Grant ${u.fullName} free access to all current adult and children’s courses, including live class links?`
                                      : `Remove all test-course access for ${u.fullName}?`;
                                  if (window.confirm(prompt)) {
                                    void handleTestAccessToggle(u.uid);
                                  }
                                }}
                                className={`px-3 py-1.5 rounded-lg border text-[11px] font-semibold disabled:opacity-50 ${
                                  u.hasTestAccess
                                    ? 'border-amber-300 text-amber-800 hover:bg-amber-50'
                                    : 'border-[#0F6B4B]/40 text-[#0F6B4B] hover:bg-[#0F6B4B]/5'
                                }`}
                              >
                                {testAccessBusyUid === u.uid
                                  ? 'Updating…'
                                  : u.hasTestAccess
                                    ? 'Remove test access'
                                    : 'Grant test access'}
                              </button>
                            </div>
                          ) : (
                            <span className="text-[11px] text-[#71717A]">Not applicable</span>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right">
                          {u.role === 'student' ? (
                            <button
                              onClick={() => onToggleUserSuspended(u.uid)}
                              className={`px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer ${
                                u.isSuspended
                                  ? 'border-[#0F6B4B] text-[#0F6B4B] hover:bg-[#0F6B4B]/5'
                                  : 'border-red-200 text-red-600 hover:bg-red-50'
                              }`}
                            >
                              {u.isSuspended ? 'Reactivate' : 'Suspend'}
                            </button>
                          ) : (
                            <span className="text-[11px] text-[#71717A] font-mono">Protected</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          <form
            onSubmit={handleTutorCredentialUpdate}
            className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4"
          >
            <div>
              <h2 className="font-display text-xl font-semibold text-[#18181B]">
                Tutor Password &amp; Security PIN
              </h2>
              <p className="text-xs text-[#52525B] mt-1">
                Reset your own or another tutor’s credentials. Your current password and PIN are
                required to authorize the change. Existing sessions for the selected account will
                be signed out.
              </p>
            </div>

            {credentialNotice && (
              <div
                role={credentialNoticeIsError ? 'alert' : 'status'}
                className={`p-3 rounded-xl border text-xs font-semibold ${
                  credentialNoticeIsError
                    ? 'bg-red-50 border-red-200 text-red-700'
                    : 'bg-[#0F6B4B]/10 border-[#0F6B4B]/30 text-[#0F6B4B]'
                }`}
              >
                {credentialNotice}
              </div>
            )}

            {credentialResult?.generatedPin && (
              <div className="p-4 rounded-xl border border-amber-300 bg-amber-50">
                <p className="text-xs font-semibold text-amber-900">
                  New six-digit PIN for {credentialResult.targetName}
                </p>
                <p className="mt-2 font-mono text-2xl font-bold tracking-[0.3em] text-amber-950">
                  {credentialResult.generatedPin}
                </p>
                <p className="mt-2 text-xs text-amber-900">
                  Copy it now and share it securely. It is shown only in this response and is never
                  stored in plaintext.
                </p>
              </div>
            )}

            {credentialResult?.targetUid === currentUser.uid && (
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="px-4 py-2 bg-[#18181B] text-white rounded-lg text-xs font-semibold"
              >
                Reload and sign in with the updated credentials
              </button>
            )}

            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] mb-1">
                  Tutor account
                </label>
                <select
                  value={credentialTargetUid}
                  onChange={(event) => {
                    setCredentialTargetUid(event.target.value);
                    setCredentialResult(null);
                    setCredentialNotice('');
                  }}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8] bg-white"
                >
                  {[currentUser, ...users.filter((user) => user.role === 'tutor' && user.uid !== currentUser.uid)].map(
                    (tutor) => (
                      <option key={tutor.uid} value={tutor.uid}>
                        {tutor.fullName} · {tutor.email}
                      </option>
                    )
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] mb-1">
                  Replacement password (optional, 12+ characters)
                </label>
                <input
                  type="password"
                  autoComplete="new-password"
                  minLength={12}
                  maxLength={1024}
                  value={replacementTutorPassword}
                  onChange={(event) => setReplacementTutorPassword(event.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] mb-1">
                  Your current administrator password
                </label>
                <input
                  type="password"
                  autoComplete="current-password"
                  required
                  value={adminCurrentPassword}
                  onChange={(event) => setAdminCurrentPassword(event.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-[#3F3F46] mb-1">
                  Your current security PIN
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  autoComplete="off"
                  required
                  value={adminCurrentPin}
                  onChange={(event) => setAdminCurrentPin(event.target.value)}
                  className="w-full px-3 py-2.5 rounded-xl border border-[#D4D4D8]"
                />
              </div>
            </div>

            <label className="flex items-start gap-2 text-xs text-[#3F3F46]">
              <input
                type="checkbox"
                checked={generateReplacementPin}
                onChange={(event) => setGenerateReplacementPin(event.target.checked)}
                className="mt-0.5"
              />
              <span>Generate a new random six-digit security PIN and display it once.</span>
            </label>

            <button
              type="submit"
              disabled={credentialBusy}
              className="px-4 py-2.5 bg-[#0F6B4B] hover:bg-[#0B533A] text-white rounded-xl text-xs font-semibold disabled:opacity-50"
            >
              {credentialBusy ? 'Updating credentials…' : 'Update tutor credentials'}
            </button>
          </form>

          <div className="bg-white border border-[#E5E3DC] rounded-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="font-display text-xl font-semibold text-[#18181B]">
                  Security & Unauthorized Access Audit Log ({auditLogs.length})
                </h3>
                <p className="text-xs text-[#52525B]">
                  Records blocked student attempts on the Tutor/Admin portal, failed logins, and admin actions.
                </p>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E5E3DC] text-[#71717A]">
                    <th className="py-2.5 px-3 font-semibold">Timestamp</th>
                    <th className="py-2.5 px-3 font-semibold">Actor</th>
                    <th className="py-2.5 px-3 font-semibold">Action & Endpoint</th>
                    <th className="py-2.5 px-3 font-semibold">Status</th>
                    <th className="py-2.5 px-3 font-semibold">Details</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E5E3DC]">
                  {auditLogs.map((log) => (
                    <tr key={log.id}>
                      <td className="py-3 px-3 font-mono text-[11px] text-[#52525B] whitespace-nowrap">
                        {log.timestamp}
                      </td>
                      <td className="py-3 px-3">
                        <div className="font-mono text-[11px] text-[#18181B]">{log.actorEmail}</div>
                        <div className="text-[11px] text-[#71717A]">{log.actorRole}</div>
                      </td>
                      <td className="py-3 px-3 font-mono text-[11px]">
                        <div className="font-semibold text-[#18181B]">{log.action}</div>
                        <div className="text-[#71717A]">{log.endpoint}</div>
                      </td>
                      <td className="py-3 px-3 font-mono font-semibold">
                        <span
                          className={
                            log.httpStatus >= 400 ? 'text-red-600' : 'text-[#0F6B4B]'
                          }
                        >
                          {log.httpStatus}
                        </span>
                      </td>
                      <td className="py-3 px-3 text-[#3F3F46]">{log.details}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};