<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount, computed, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { supabase } from '@/lib/supabase'
import { useAuthStore } from '@/stores/auth'
import { loadTrackData, reachedMilestones, hasPassed, milestoneLabel } from '@/lib/quiz'
import { notifyQuizUnlocked } from '@/lib/notifications'
import { loadYouTubeIframeApi, type YTPlayer } from '@/lib/youtube'
import { documentEmbedUrl, hasAnyVideo, hydrateModuleUploadedVideo } from '@/lib/materials'
import { courseProgress, type CourseVM } from '@/lib/courses'
import { loadAllPublishedCoursesAndEnrolments } from '@/lib/courseAssignments'
import PracticeQuiz from '@/components/PracticeQuiz.vue'
import CertificateModal from '@/components/CertificateModal.vue'
import { buildCertificateData, type CertificateData } from '@/lib/certificate'
import { recordLearningActivity } from '@/lib/monitoring'
import { enterElementFullscreen, exitDocumentFullscreen, getActiveFullscreenElement } from '@/lib/videoFullscreen'
import {
  extractVideoCheckpoints,
  findDueCheckpoint,
  formatTimestampSeconds,
  getCheckpointMarkerPct,
  type VideoCheckpoint,
} from '@/lib/videoCheckpoints'
import type { Module, VideoCompletion, QuizQuestion } from '@/lib/database.types'

// Real watch-time tracking via the YouTube IFrame Player API: the furthest point actually
// watched (maxWatched) is tracked continuously, progress is checked against it every half
// second, and any attempt to scrub ahead of that point gets snapped straight back — so
// fast-forwarding to the end no longer marks a module complete. Completion fires automatically
// once watched progress crosses 95% of the video's duration.

const CAPTION_LANGUAGES = [
  { code: 'en', label: 'English' },
  { code: 'es', label: 'Spanish' },
  { code: 'fr', label: 'French' },
  { code: 'hi', label: 'Hindi' },
  { code: 'ur', label: 'Urdu' },
]

// Tight enough to catch a skip within well under a second, loose enough that normal playback
// between polls (and the postMessage round-trip to the YouTube iframe) never false-triggers it.
const SEEK_TOLERANCE_SECONDS = 0.75
const COMPLETE_THRESHOLD = 0.95
const SAVE_INTERVAL_MS = 5000
const POLL_INTERVAL_MS = 200

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()
const module_ = ref<Module | null>(null)
const completed = ref(false)
const ccOn = ref(false)
const ccLang = ref('en')

const videoStageEl = ref<HTMLDivElement | null>(null)
const playerEl = ref<HTMLDivElement | null>(null)
const player = ref<YTPlayer | null>(null)
const htmlVideoEl = ref<HTMLVideoElement | null>(null)
const maxWatched = ref(0)
const currentTime = ref(0)
const ytDuration = ref(0)
const htmlDuration = ref(0)
const isPlaying = ref(false)
const isNativeFullscreen = ref(false)
const isPseudoFullscreen = ref(false)
const isFullscreen = computed(() => isNativeFullscreen.value || isPseudoFullscreen.value)
const moduleQuestions = ref<QuizQuestion[]>([])
const answeredCheckpointIds = ref<Set<number>>(new Set())
const activeCheckpoint = ref<VideoCheckpoint | null>(null)
const checkpointChoice = ref<number | null>(null)
const checkpointSubmitted = ref(false)
let pollTimer: ReturnType<typeof setInterval> | undefined
let saveTimer: ReturnType<typeof setInterval> | undefined
let lastProgressEventAt = 0

const course = ref<CourseVM | null>(null)
const courseCompletions = ref<VideoCompletion[]>([])
const quizOpen = ref(false)
const showCertModal = ref(false)
const autoOpenedCert = ref(false)
const certData = computed<CertificateData | null>(() => {
  if (!course.value || !progress.value || !auth.profile) return null
  return buildCertificateData(course.value, progress.value, auth.profile, courseCompletions.value)
})

function openCertificate() {
  autoOpenedCert.value = false
  showCertModal.value = true
}

const lessonIndex = computed(() => (course.value && module_.value ? course.value.lessons.findIndex((l) => l.id === module_.value!.id) : -1))
const prevLesson = computed(() => (course.value && lessonIndex.value > 0 ? course.value.lessons[lessonIndex.value - 1] : null))
const nextLesson = computed(() => (course.value && lessonIndex.value >= 0 ? course.value.lessons[lessonIndex.value + 1] ?? null : null))
const progress = computed(() => (course.value ? courseProgress(course.value, courseCompletions.value) : null))
const doneIds = computed(() => new Set(courseCompletions.value.filter((c) => c.completed).map((c) => c.module_id)))

function lessonKind(l: Module) {
  const hasVid = hasAnyVideo(l)
  if (hasVid && l.document_url) return `Video + ${l.document_type?.toUpperCase() ?? 'Doc'}`
  return hasVid ? `Video · ${Math.max(1, Math.round(l.duration_seconds / 60))} min` : l.document_url ? 'Document' : 'Lesson'
}

const hasYoutube = computed(() => !!module_.value?.youtube_id)
const hasUploadedVideo = computed(() => !!module_.value?.video_url)
const hasVideo = computed(() => hasYoutube.value || hasUploadedVideo.value)
const hasDocument = computed(() => !!module_.value?.document_url && !!module_.value?.document_type)
const mediaTabCount = computed(() => [hasYoutube.value, hasUploadedVideo.value, hasDocument.value].filter(Boolean).length)
const activeTab = ref<'youtube' | 'uploaded_video' | 'document'>('youtube')

const activeVideoKind = computed<'youtube' | 'uploaded_video' | null>(() => {
  if (activeTab.value === 'youtube' && hasYoutube.value) return 'youtube'
  if (activeTab.value === 'uploaded_video' && hasUploadedVideo.value) return 'uploaded_video'
  if (activeTab.value === 'document') return null
  if (hasYoutube.value) return 'youtube'
  if (hasUploadedVideo.value) return 'uploaded_video'
  return null
})

const duration = computed(() => {
  if (activeVideoKind.value === 'uploaded_video') return htmlDuration.value
  if (activeVideoKind.value === 'youtube') return ytDuration.value
  return 0
})

const watchedPct = computed(() => (duration.value > 0 ? Math.min(100, Math.round((maxWatched.value / duration.value) * 100)) : 0))
const currentPct = computed(() => (duration.value > 0 ? Math.min(100, Math.round((currentTime.value / duration.value) * 100)) : 0))

const checkpoints = computed(() => extractVideoCheckpoints(moduleQuestions.value))
const answeredCheckpointsCount = computed(
  () => checkpoints.value.filter((cp) => answeredCheckpointIds.value.has(cp.id)).length,
)
const activeCheckpointIndex = computed(() =>
  activeCheckpoint.value ? checkpoints.value.findIndex((cp) => cp.id === activeCheckpoint.value!.id) : -1,
)
const activeCheckpointCorrect = computed(() =>
  activeCheckpoint.value ? checkpointChoice.value === activeCheckpoint.value.correct_index : false,
)
const visibleCheckpointMarkers = computed(() => {
  if (duration.value <= 0) return []
  return checkpoints.value
    .map((cp, index) => {
      const pct = getCheckpointMarkerPct(cp.timestampSeconds, duration.value)
      if (pct === null) return null
      return {
        ...cp,
        index,
        pct,
        answered: answeredCheckpointIds.value.has(cp.id),
      }
    })
    .filter((m): m is VideoCheckpoint & { index: number; pct: number; answered: boolean } => m !== null)
})

function checkpointStorageKey(userId: string, modId: number): string {
  return `captain-lms:video-checkpoints:${userId}:${modId}`
}

function loadAnsweredCheckpoints(userId: string | undefined, modId: number) {
  if (!userId || !Number.isFinite(modId)) {
    answeredCheckpointIds.value = new Set()
    return
  }
  try {
    const raw = window.localStorage.getItem(checkpointStorageKey(userId, modId))
    if (!raw) {
      answeredCheckpointIds.value = new Set()
      return
    }
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) {
      answeredCheckpointIds.value = new Set(parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n)))
    } else {
      answeredCheckpointIds.value = new Set()
    }
  } catch {
    answeredCheckpointIds.value = new Set()
  }
}

function saveAnsweredCheckpoints() {
  const userId = auth.profile?.id
  const modId = module_.value?.id
  if (!userId || !modId) return
  try {
    window.localStorage.setItem(
      checkpointStorageKey(userId, modId),
      JSON.stringify([...answeredCheckpointIds.value]),
    )
  } catch {
    // Ignore storage quota or privacy-mode errors.
  }
}

function pauseVideoNow() {
  player.value?.pauseVideo()
  htmlVideoEl.value?.pause()
  isPlaying.value = false
}

function resumeVideoNow() {
  if (activeVideoKind.value === 'youtube' && player.value) {
    player.value.playVideo()
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    void htmlVideoEl.value.play()
  }
}

function triggerCheckpoint(cp: VideoCheckpoint) {
  pauseVideoNow()
  activeCheckpoint.value = cp
  checkpointChoice.value = null
  checkpointSubmitted.value = false
}

function submitCheckpointAnswer() {
  const cp = activeCheckpoint.value
  if (!cp || checkpointChoice.value === null || checkpointSubmitted.value) return
  checkpointSubmitted.value = true
  if (!answeredCheckpointIds.value.has(cp.id)) {
    const next = new Set(answeredCheckpointIds.value)
    next.add(cp.id)
    answeredCheckpointIds.value = next
    saveAnsweredCheckpoints()
  }
}

function continueAfterCheckpoint() {
  const timeNow = currentTime.value
  activeCheckpoint.value = null
  checkpointChoice.value = null
  checkpointSubmitted.value = false
  const nextDue = findDueCheckpoint({
    checkpoints: checkpoints.value,
    currentTime: timeNow,
    answeredIds: answeredCheckpointIds.value,
    skipCompleted: completed.value,
  })
  if (nextDue) {
    triggerCheckpoint(nextDue)
    return
  }
  resumeVideoNow()
}

function rewindFromCheckpoint(seconds = 10) {
  activeCheckpoint.value = null
  checkpointChoice.value = null
  checkpointSubmitted.value = false
  rewindVideo(seconds)
  resumeVideoNow()
}

function formatSeconds(sec: number): string {
  const s = Math.max(0, Math.floor(sec || 0))
  const m = Math.floor(s / 60)
  const rem = s % 60
  return `${m}:${String(rem).padStart(2, '0')}`
}

onMounted(async () => {
  const id = Number(route.params.id)
  const [{ data: rawMod }, { data: comp }, { data: qs }] = await Promise.all([
    supabase.from('modules').select('*').eq('id', id).single(),
    supabase
      .from('video_completions')
      .select('*')
      .eq('module_id', id)
      .eq('user_id', auth.profile?.id ?? '')
      .maybeSingle(),
    supabase.from('quiz_questions').select('*').eq('module_id', id).order('id'),
  ])
  module_.value = await hydrateModuleUploadedVideo((rawMod as Module | null) ?? null)
  moduleQuestions.value = ((qs ?? []) as QuizQuestion[]).map((q) => ({
    ...q,
    options: Array.isArray(q.options) ? q.options : [],
  }))
  loadAnsweredCheckpoints(auth.profile?.id, id)
  completed.value = comp?.completed ?? false
  maxWatched.value = comp?.watched_seconds ?? 0
  void loadCourseContext()

  if (module_.value?.youtube_id) {
    activeTab.value = 'youtube'
    await loadYouTubeIframeApi()
    initPlayer()
  } else if (module_.value?.video_url) {
    activeTab.value = 'uploaded_video'
  } else if (module_.value?.document_url) {
    activeTab.value = 'document'
  }
  window.addEventListener('keydown', onKeydown)
  document.addEventListener('fullscreenchange', onFullscreenChange)
  document.addEventListener('webkitfullscreenchange', onFullscreenChange)
})

function onFullscreenChange() {
  const active = getActiveFullscreenElement(document)
  isNativeFullscreen.value = !!active && active === videoStageEl.value
  if (isNativeFullscreen.value) {
    isPseudoFullscreen.value = false
  }
}

async function toggleFullscreen() {
  if (!activeVideoKind.value) return
  if (isFullscreen.value) {
    await exitFullscreenIfActive()
    return
  }
  const mode = await enterElementFullscreen(videoStageEl.value)
  if (mode === 'pseudo') {
    isPseudoFullscreen.value = true
  } else {
    isNativeFullscreen.value = true
  }
}

async function exitFullscreenIfActive() {
  isPseudoFullscreen.value = false
  isNativeFullscreen.value = false
  await exitDocumentFullscreen(document)
}

function onKeydown(e: KeyboardEvent) {
  const tag = (e.target as HTMLElement)?.tagName
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return
  if (e.key === 'ArrowLeft' || e.key === 'j') {
    if (activeCheckpoint.value) return
    e.preventDefault()
    rewindVideo(10)
  } else if ((e.key === 'f' || e.key === 'F') && activeVideoKind.value) {
    e.preventDefault()
    void toggleFullscreen()
  } else if (e.key === 'Escape' && isPseudoFullscreen.value) {
    isPseudoFullscreen.value = false
  }
}

async function loadCourseContext() {
  const userId = auth.profile?.id
  if (!userId || !module_.value) return
  const [catalogData, { data: comps }] = await Promise.all([
    loadAllPublishedCoursesAndEnrolments(userId),
    supabase.from('video_completions').select('*').eq('user_id', userId),
  ])
  courseCompletions.value = (comps ?? []) as VideoCompletion[]
  course.value = catalogData.courses.find((c) => c.lessons.some((l) => l.id === module_.value!.id)) ?? null

  const activeCourseId = course.value?.dbId ?? module_.value.course_id ?? null
  void recordLearningActivity({
    userId,
    courseId: activeCourseId,
    moduleId: module_.value.id,
    eventType: 'lesson_view',
    progressPct: progress.value?.pct ?? null,
    metadata: { lesson_title: module_.value.title },
  })
}

function goLesson(l: Module | null | undefined) {
  if (l) router.push(`/app/modules/${l.id}`)
}

onBeforeUnmount(() => {
  window.removeEventListener('keydown', onKeydown)
  document.removeEventListener('fullscreenchange', onFullscreenChange)
  document.removeEventListener('webkitfullscreenchange', onFullscreenChange)
  void exitFullscreenIfActive()
  stopTimers()
  void saveProgress()
  htmlVideoEl.value?.pause()
  player.value?.destroy()
})

function switchTab(nextTab: 'youtube' | 'uploaded_video' | 'document') {
  if (activeTab.value === nextTab) return
  if (nextTab === 'document' && isFullscreen.value) {
    void exitFullscreenIfActive()
  }
  player.value?.pauseVideo()
  htmlVideoEl.value?.pause()
  isPlaying.value = false
  activeTab.value = nextTab
  if (nextTab === 'youtube' && player.value) {
    currentTime.value = player.value.getCurrentTime()
  } else if (nextTab === 'uploaded_video' && htmlVideoEl.value) {
    currentTime.value = htmlVideoEl.value.currentTime
  }
}

function initPlayer() {
  if (!playerEl.value || !module_.value?.youtube_id || !window.YT) return
  player.value = new window.YT.Player(playerEl.value, {
    videoId: module_.value.youtube_id,
    // Privacy-enhanced (youtube-nocookie.com) host — doesn't tie playback to whatever Google
    // account the viewer happens to be signed into, so no personalized related-video suggestions.
    host: 'https://www.youtube-nocookie.com',
    playerVars: {
      enablejsapi: 1,
      rel: 0, // no related videos on pause/end
      modestbranding: 1,
      iv_load_policy: 3, // no video annotations/cards
      disablekb: 1, // no keyboard seeking/speed shortcuts
      fs: 0, // no fullscreen button
      controls: 0, // no native control bar at all — no scrubber, no speed menu, no skip-10s
      playsinline: 1,
    },
    events: {
      onReady: (e) => {
        ytDuration.value = e.target.getDuration()
        if (maxWatched.value > 0 && ytDuration.value > 0) {
          e.target.seekTo(Math.min(maxWatched.value, ytDuration.value), true)
        }
        applyCaptions()
        startTimers()
        void cacheRealDuration(ytDuration.value)
      },
      onStateChange: (e) => {
        if (activeVideoKind.value === 'youtube') {
          isPlaying.value = e.data === 1 // YT.PlayerState.PLAYING
        }
      },
    },
  })
}

function onHtmlVideoMetadata() {
  const el = htmlVideoEl.value
  if (!el || !Number.isFinite(el.duration) || el.duration <= 0) return
  htmlDuration.value = el.duration
  if (maxWatched.value > 0) {
    el.currentTime = Math.min(maxWatched.value, el.duration)
  }
  if (activeVideoKind.value === 'uploaded_video') {
    currentTime.value = el.currentTime
  }
  startTimers()
  if (!hasYoutube.value || module_.value?.duration_seconds === 300) {
    void cacheRealDuration(el.duration)
  }
}

function onHtmlVideoPlay() {
  if (activeVideoKind.value !== 'uploaded_video') return
  if (activeCheckpoint.value) {
    pauseVideoNow()
    return
  }
  isPlaying.value = true
  startTimers()
}

function onHtmlVideoPause() {
  if (activeVideoKind.value === 'uploaded_video') {
    isPlaying.value = false
  }
}

function onHtmlVideoTimeUpdate() {
  if (activeVideoKind.value !== 'uploaded_video') return
  checkProgress()
}

function onHtmlVideoSeeking() {
  const el = htmlVideoEl.value
  if (!el) return
  if (activeCheckpoint.value) {
    const allowed = Math.min(maxWatched.value, activeCheckpoint.value.timestampSeconds)
    if (el.currentTime > allowed + SEEK_TOLERANCE_SECONDS) {
      el.currentTime = allowed
    }
    return
  }
  if (completed.value) return
  if (el.currentTime > maxWatched.value + SEEK_TOLERANCE_SECONDS) {
    el.currentTime = maxWatched.value
  }
}

function onHtmlVideoEnded() {
  if (activeVideoKind.value === 'uploaded_video') {
    isPlaying.value = false
  }
  if (!completed.value && htmlDuration.value > 0) {
    const due = findDueCheckpoint({
      checkpoints: checkpoints.value,
      currentTime: htmlDuration.value,
      answeredIds: answeredCheckpointIds.value,
      skipCompleted: completed.value,
    })
    if (due) {
      if (htmlVideoEl.value) {
        htmlVideoEl.value.currentTime = due.timestampSeconds
      }
      currentTime.value = due.timestampSeconds
      triggerCheckpoint(due)
      return
    }
    maxWatched.value = Math.max(maxWatched.value, htmlDuration.value)
    void markComplete()
  }
}

// YouTube/HTML5 video knows the real length; the DB only has a 300s placeholder until played once.
async function cacheRealDuration(realSeconds: number) {
  if (!module_.value || realSeconds <= 0) return
  const real = Math.round(realSeconds)
  if (Math.abs(real - module_.value.duration_seconds) < 3) return
  // A narrow RPC rather than a direct table update — employees have no general write access to
  // modules, and this function only ever touches duration_seconds.
  await supabase.rpc('cache_module_duration', { p_module_id: module_.value.id, p_seconds: real })
  module_.value.duration_seconds = real
}

function togglePlayback() {
  if (activeCheckpoint.value) return
  if (activeVideoKind.value === 'youtube' && player.value) {
    if (isPlaying.value) player.value.pauseVideo()
    else player.value.playVideo()
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    if (htmlVideoEl.value.paused) void htmlVideoEl.value.play()
    else htmlVideoEl.value.pause()
  }
}

function restartVideo() {
  if (activeCheckpoint.value) return
  if (activeVideoKind.value === 'youtube' && player.value) {
    // Rewinding is always allowed — only skipping ahead is blocked — so this just jumps back to 0
    // and resumes play; it doesn't touch maxWatched or the completion state already earned.
    player.value.seekTo(0, true)
    player.value.playVideo()
    currentTime.value = 0
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    htmlVideoEl.value.currentTime = 0
    void htmlVideoEl.value.play()
    currentTime.value = 0
  }
}

function rewindVideo(seconds = 10) {
  if (activeCheckpoint.value) return
  if (activeVideoKind.value === 'youtube' && player.value) {
    const current = player.value.getCurrentTime()
    const target = Math.max(0, current - seconds)
    player.value.seekTo(target, true)
    currentTime.value = target
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    const target = Math.max(0, htmlVideoEl.value.currentTime - seconds)
    htmlVideoEl.value.currentTime = target
    currentTime.value = target
  }
}

function seekBackTo(event: MouseEvent) {
  if (activeCheckpoint.value || duration.value <= 0) return
  const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
  const clickFraction = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width))
  const targetTime = clickFraction * duration.value
  // Rewind capability: Allow jumping backward freely to any point up to maxWatched (or anywhere once completed)
  let ceiling = completed.value ? duration.value : maxWatched.value
  if (!completed.value) {
    const firstUnanswered = checkpoints.value.find((cp) => !answeredCheckpointIds.value.has(cp.id))
    if (firstUnanswered) ceiling = Math.min(ceiling, firstUnanswered.timestampSeconds)
  }
  const allowed = Math.min(targetTime, ceiling)
  if (activeVideoKind.value === 'youtube' && player.value) {
    player.value.seekTo(allowed, true)
    currentTime.value = allowed
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    htmlVideoEl.value.currentTime = allowed
    currentTime.value = allowed
  }
}

function startTimers() {
  if (pollTimer && saveTimer) return
  stopTimers()
  pollTimer = setInterval(checkProgress, POLL_INTERVAL_MS)
  saveTimer = setInterval(() => {
    void saveProgress()
    void logStudyTick()
  }, SAVE_INTERVAL_MS)
}

function stopTimers() {
  if (pollTimer) clearInterval(pollTimer)
  if (saveTimer) clearInterval(saveTimer)
  pollTimer = undefined
  saveTimer = undefined
}

function checkProgress() {
  if (activeVideoKind.value === 'youtube' && player.value) {
    const current = player.value.getCurrentTime()
    currentTime.value = current
    if (activeCheckpoint.value) {
      if (isPlaying.value) pauseVideoNow()
      return
    }
    if (completed.value) return

    if (current > maxWatched.value + SEEK_TOLERANCE_SECONDS) {
      // Tried to skip ahead — snap back to the furthest point actually watched.
      player.value.seekTo(maxWatched.value, true)
      return
    }

    const due = findDueCheckpoint({
      checkpoints: checkpoints.value,
      currentTime: current,
      answeredIds: answeredCheckpointIds.value,
      skipCompleted: completed.value,
    })
    if (due) {
      if (current > due.timestampSeconds + 1.5) {
        player.value.seekTo(due.timestampSeconds, true)
        currentTime.value = due.timestampSeconds
      }
      triggerCheckpoint(due)
      return
    }

    if (current > maxWatched.value) maxWatched.value = current

    if (ytDuration.value > 0 && maxWatched.value >= ytDuration.value * COMPLETE_THRESHOLD) {
      void markComplete()
    }
  } else if (activeVideoKind.value === 'uploaded_video' && htmlVideoEl.value) {
    const current = htmlVideoEl.value.currentTime
    currentTime.value = current
    if (activeCheckpoint.value) {
      if (!htmlVideoEl.value.paused) pauseVideoNow()
      return
    }
    if (completed.value) return

    if (current > maxWatched.value + SEEK_TOLERANCE_SECONDS) {
      htmlVideoEl.value.currentTime = maxWatched.value
      return
    }

    const due = findDueCheckpoint({
      checkpoints: checkpoints.value,
      currentTime: current,
      answeredIds: answeredCheckpointIds.value,
      skipCompleted: completed.value,
    })
    if (due) {
      if (current > due.timestampSeconds + 1.5) {
        htmlVideoEl.value.currentTime = due.timestampSeconds
        currentTime.value = due.timestampSeconds
      }
      triggerCheckpoint(due)
      return
    }

    if (current > maxWatched.value) maxWatched.value = current

    if (htmlDuration.value > 0 && maxWatched.value >= htmlDuration.value * COMPLETE_THRESHOLD) {
      void markComplete()
    }
  }
}

// The revamp adds last_watched_at; until that SQL has been run, fall back to the original columns.
async function upsertCompletion(row: Record<string, unknown>) {
  const withStamp = { ...row, last_watched_at: new Date().toISOString() }
  const { error } = await supabase.from('video_completions').upsert(withStamp, { onConflict: 'user_id,module_id' })
  if (error) await supabase.from('video_completions').upsert(row, { onConflict: 'user_id,module_id' })
}

async function saveProgress() {
  if (!module_.value || !auth.profile || completed.value || maxWatched.value <= 0) return
  await upsertCompletion({
    user_id: auth.profile.id,
    module_id: module_.value.id,
    watched_seconds: Math.floor(maxWatched.value),
    completed: false,
  })
  const now = Date.now()
  if (now - lastProgressEventAt >= 30_000) {
    lastProgressEventAt = now
    void recordLearningActivity({
      userId: auth.profile.id,
      courseId: course.value?.dbId ?? module_.value.course_id ?? null,
      moduleId: module_.value.id,
      eventType: 'progress_update',
      progressPct: progress.value?.pct ?? null,
      metadata: { watched_seconds: Math.floor(maxWatched.value) },
    })
  }
}

async function logStudyTick() {
  if (!isPlaying.value) return
  // Feeds the streak and weekly-goal widgets; silently ignored if the revamp SQL isn't in place yet.
  await supabase.rpc('log_study_seconds', { p_seconds: Math.round(SAVE_INTERVAL_MS / 1000) })
}

async function markComplete() {
  if (!module_.value || !auth.profile || completed.value) return
  const wasAlreadyCompletedCourse = progress.value?.status === 'completed'
  completed.value = true // set first so the poll loop and any re-entry stop immediately
  stopTimers()
  await upsertCompletion({
    user_id: auth.profile.id,
    module_id: module_.value.id,
    watched_seconds: Math.floor(duration.value || module_.value.duration_seconds),
    completed: true,
    completed_at: new Date().toISOString(),
  })
  await refreshCompletions()

  if (!wasAlreadyCompletedCourse && progress.value?.status === 'completed') {
    autoOpenedCert.value = true
    showCertModal.value = true
  }

  void recordLearningActivity({
    userId: auth.profile.id,
    courseId: course.value?.dbId ?? module_.value.course_id ?? null,
    moduleId: module_.value.id,
    eventType: progress.value?.status === 'completed' ? 'course_completed' : 'lesson_completed',
    progressPct: progress.value?.pct ?? 100,
    metadata: { lesson_title: module_.value.title },
  })

  const { track, completions, attempts } = await loadTrackData(auth.profile.id, auth.profile.department)
  for (const m of reachedMilestones(track, completions)) {
    if (!hasPassed(m, attempts)) await notifyQuizUnlocked(auth.profile.id, m, milestoneLabel(m, track))
  }
}

// Fallback for modules with no video attached yet — nothing to auto-track, so let the employee
// mark it complete manually.
async function markCompleteManually() {
  if (!module_.value || !auth.profile) return
  const wasAlreadyCompletedCourse = progress.value?.status === 'completed'
  completed.value = true
  await upsertCompletion({
    user_id: auth.profile.id,
    module_id: module_.value.id,
    watched_seconds: module_.value.duration_seconds,
    completed: true,
    completed_at: new Date().toISOString(),
  })
  await refreshCompletions()

  if (!wasAlreadyCompletedCourse && progress.value?.status === 'completed') {
    autoOpenedCert.value = true
    showCertModal.value = true
  }

  void recordLearningActivity({
    userId: auth.profile.id,
    courseId: course.value?.dbId ?? module_.value.course_id ?? null,
    moduleId: module_.value.id,
    eventType: progress.value?.status === 'completed' ? 'course_completed' : 'lesson_completed',
    progressPct: progress.value?.pct ?? 100,
    metadata: { lesson_title: module_.value.title, manual_review: true },
  })

  const { track, completions, attempts } = await loadTrackData(auth.profile.id, auth.profile.department)
  for (const m of reachedMilestones(track, completions)) {
    if (!hasPassed(m, attempts)) await notifyQuizUnlocked(auth.profile.id, m, milestoneLabel(m, track))
  }
}

function applyCaptions() {
  if (!player.value) return
  if (ccOn.value) {
    player.value.loadModule('captions')
    player.value.setOption('captions', 'track', { languageCode: ccLang.value })
  } else {
    player.value.unloadModule('captions')
  }
}

async function refreshCompletions() {
  if (!auth.profile) return
  const { data } = await supabase.from('video_completions').select('*').eq('user_id', auth.profile.id)
  courseCompletions.value = (data ?? []) as VideoCompletion[]
}

watch([ccOn, ccLang], applyCaptions)
</script>

<template>
  <div v-if="module_">
    <RouterLink class="back-link" to="/app/catalog">← Course catalog</RouterLink>
    <div class="topline" style="margin-top: 6px">
      <div>
        <h2>{{ course?.title ?? module_.title }}</h2>
        <p v-if="course">Lesson {{ lessonIndex + 1 }} of {{ course.lessons.length }} · {{ module_.title }}</p>
        <p v-else>{{ module_.department }}</p>
      </div>
      <div v-if="progress" class="card" style="padding: 10px 16px; min-width: 230px">
        <div class="row"><div class="bar"><i :style="{ width: progress.pct + '%' }" /></div><b style="white-space: nowrap">{{ progress.pct }}% complete</b></div>
        <button
          v-if="progress.pct === 100"
          class="btn btn-primary btn-sm"
          style="margin-top: 8px; width: 100%; font-size: 11.5px; background: linear-gradient(135deg, #10b981, #059669); border: none"
          @click="openCertificate"
        >
          🏆 Download PDF Certificate
        </button>
      </div>
    </div>

    <div class="player-grid" :class="{ single: !course }">
      <div>
        <div class="card" style="padding: 16px">
          <!-- Multi-Media Tab Selector (YouTube + Uploaded Video + Document/Presentation) -->
          <div v-if="mediaTabCount > 1" class="row wrap" style="gap: 8px; margin-bottom: 14px; align-items: center">
            <button
              v-if="hasYoutube"
              class="chip-btn"
              :class="{ on: activeTab === 'youtube' }"
              @click="switchTab('youtube')"
            >
              ▶ YouTube Video
            </button>
            <button
              v-if="hasUploadedVideo"
              class="chip-btn"
              :class="{ on: activeTab === 'uploaded_video' }"
              @click="switchTab('uploaded_video')"
            >
              🎬 Uploaded Video ({{ module_.video_type?.toUpperCase() ?? 'VIDEO' }})
            </button>
            <button
              v-if="hasDocument"
              class="chip-btn"
              :class="{ on: activeTab === 'document' }"
              @click="switchTab('document')"
            >
              📄 Reading Material ({{ module_.document_type?.toUpperCase() }})
            </button>
            <a
              v-if="hasDocument && activeTab === 'document'"
              :href="module_.document_url as string"
              target="_blank"
              class="btn btn-ghost btn-sm"
              style="margin-left: auto; font-size: 11.5px"
            >
              Open Document ↗
            </a>
          </div>

          <div
            v-show="activeVideoKind"
            ref="videoStageEl"
            class="video-stage"
            :class="{ 'is-fullscreen': isFullscreen, 'pseudo-fullscreen': isPseudoFullscreen }"
          >
            <div v-if="isFullscreen" class="stage-fs-topbar">
              <span class="stage-fs-title">{{ module_.title }}</span>
              <button
                type="button"
                class="btn btn-ghost btn-sm stage-fs-exit"
                aria-label="Exit full screen"
                @click="toggleFullscreen"
              >
                ✕ Exit full screen
              </button>
            </div>

            <div
              v-if="hasYoutube"
              v-show="activeVideoKind === 'youtube'"
              class="video-box"
            >
              <div ref="playerEl" style="width: 100%; height: 100%" />
              <div class="video-cover" v-show="!activeCheckpoint" :class="{ paused: !isPlaying }" @click="togglePlayback">
                <span v-if="!isPlaying" class="video-cover-play">▶</span>
                <button
                  type="button"
                  class="video-fs-fab"
                  :title="isFullscreen ? 'Exit full screen (F)' : 'Full screen (F)'"
                  :aria-label="isFullscreen ? 'Exit full screen' : 'Full screen'"
                  @click.stop="toggleFullscreen"
                >
                  {{ isFullscreen ? '✕' : '⛶' }}
                </button>
              </div>
            </div>

            <div
              v-if="hasUploadedVideo"
              v-show="activeVideoKind === 'uploaded_video'"
              class="video-box"
            >
              <video
                ref="htmlVideoEl"
                :src="module_.video_url!"
                playsinline
                preload="metadata"
                disablepictureinpicture
                controlslist="nodownload noplaybackrate"
                style="width: 100%; height: 100%; display: block; object-fit: contain; background: #000"
                @contextmenu.prevent
                @loadedmetadata="onHtmlVideoMetadata"
                @play="onHtmlVideoPlay"
                @pause="onHtmlVideoPause"
                @timeupdate="onHtmlVideoTimeUpdate"
                @seeking="onHtmlVideoSeeking"
                @ended="onHtmlVideoEnded"
              />
              <div class="video-cover" v-show="!activeCheckpoint" :class="{ paused: !isPlaying }" @click="togglePlayback">
                <span v-if="!isPlaying" class="video-cover-play">▶</span>
                <button
                  type="button"
                  class="video-fs-fab"
                  :title="isFullscreen ? 'Exit full screen (F)' : 'Full screen (F)'"
                  :aria-label="isFullscreen ? 'Exit full screen' : 'Full screen'"
                  @click.stop="toggleFullscreen"
                >
                  {{ isFullscreen ? '✕' : '⛶' }}
                </button>
              </div>
            </div>

            <div class="stage-controls-wrap">
              <div v-if="activeVideoKind" class="row wrap" style="margin-top: 12px; gap: 8px; align-items: center">
                <button class="btn btn-primary btn-sm" :disabled="!!activeCheckpoint" @click="togglePlayback">{{ isPlaying ? '⏸ Pause' : '▶ Play' }}</button>
                <button class="btn btn-ghost btn-sm" :disabled="!!activeCheckpoint" title="Rewind 10 seconds" @click="rewindVideo(10)">⏪ 10s</button>
                <button class="btn btn-ghost btn-sm" :disabled="!!activeCheckpoint" title="Rewind 30 seconds" @click="rewindVideo(30)">⏪ 30s</button>
                <button class="btn btn-ghost btn-sm" :disabled="!!activeCheckpoint" title="Restart video from beginning" @click="restartVideo">⟲ Start over</button>
                <button
                  v-if="activeVideoKind === 'youtube'"
                  class="btn btn-ghost btn-sm"
                  :class="{ 'btn-primary': ccOn }"
                  title="Toggle captions"
                  @click="ccOn = !ccOn"
                >
                  CC {{ ccOn ? 'on' : 'off' }}
                </button>
                <select v-if="activeVideoKind === 'youtube' && ccOn" v-model="ccLang" style="width: auto">
                  <option v-for="l in CAPTION_LANGUAGES" :key="l.code" :value="l.code">{{ l.label }}</option>
                </select>
                <button
                  type="button"
                  class="btn btn-ghost btn-sm"
                  :title="isFullscreen ? 'Exit full screen (F)' : 'Watch in full screen (F)'"
                  @click="toggleFullscreen"
                >
                  {{ isFullscreen ? '✕ Exit full screen' : '⛶ Full screen' }}
                </button>
                <span class="lock-note" style="margin-left: auto">🔒 Rewind enabled · Skip ahead locked</span>
              </div>

              <div v-if="activeVideoKind" style="margin-top: 12px">
                <div class="row" style="align-items: center; gap: 10px">
                  <span class="sub" style="font-size: 12px; font-family: var(--font-numeric); font-variant-numeric: tabular-nums; min-width: 38px; text-align: right">
                    {{ formatSeconds(currentTime) }}
                  </span>
                  <div
                    class="bar video-progress-track"
                    :title="activeCheckpoint ? 'Answer the question to continue' : 'Click anywhere to jump back in video'"
                    @click="seekBackTo"
                  >
                    <div class="video-progress-fills">
                      <!-- Max watched ceiling boundary -->
                      <i
                        style="position: absolute; left: 0; top: 0; bottom: 0; background: rgba(221, 51, 51, 0.35); pointer-events: none"
                        :style="{ width: watchedPct + '%' }"
                      />
                      <!-- Current playback position -->
                      <i
                        style="position: absolute; left: 0; top: 0; bottom: 0; background: var(--accent); pointer-events: none"
                        :style="{ width: currentPct + '%' }"
                      />
                    </div>
                    <span
                      v-for="m in visibleCheckpointMarkers"
                      :key="m.id"
                      class="checkpoint-marker"
                      :class="{ answered: m.answered, active: activeCheckpoint?.id === m.id }"
                      :style="{ left: m.pct + '%' }"
                      :title="`Question ${m.index + 1} at ${formatTimestampSeconds(m.timestampSeconds)}${m.answered ? ' (answered)' : ''}`"
                    />
                  </div>
                  <span class="sub" style="font-size: 12px; font-family: var(--font-numeric); font-variant-numeric: tabular-nums; min-width: 38px">
                    {{ formatSeconds(duration) }}
                  </span>
                </div>
                <div class="progress-meta-row">
                  <p v-if="!completed && !isFullscreen" class="hint" style="margin: 0">
                    You can freely rewind or jump back to review. Skipping ahead is locked until watched. Completes automatically at 95%.
                  </p>
                  <span v-if="checkpoints.length > 0" class="checkpoint-status">
                    <span class="checkpoint-dot-legend" />
                    <span class="num-font">{{ checkpoints.length }}</span> in-video question{{ checkpoints.length === 1 ? '' : 's' }} · <span class="num-font">{{ answeredCheckpointsCount }}</span> answered
                  </span>
                </div>
              </div>
            </div>

            <!-- Mid-video interactive checkpoint overlay (inside .video-stage so it works in full screen too) -->
            <div v-if="activeCheckpoint" class="checkpoint-overlay" role="dialog" aria-modal="true" aria-label="In-video question">
              <div class="checkpoint-card">
                <div class="checkpoint-card-head">
                  <span class="checkpoint-kicker">
                    Question {{ activeCheckpointIndex + 1 }} of {{ checkpoints.length }} · {{ formatTimestampSeconds(activeCheckpoint.timestampSeconds) }}
                  </span>
                  <span class="checkpoint-paused-label">Video paused</span>
                </div>
                <h3 class="checkpoint-question">{{ activeCheckpoint.question }}</h3>

                <div class="checkpoint-options">
                  <button
                    v-for="(opt, oi) in activeCheckpoint.options"
                    :key="oi"
                    type="button"
                    class="checkpoint-option"
                    :class="{
                      selected: !checkpointSubmitted && checkpointChoice === oi,
                      correct: checkpointSubmitted && oi === activeCheckpoint.correct_index,
                      wrong: checkpointSubmitted && checkpointChoice === oi && oi !== activeCheckpoint.correct_index,
                    }"
                    :disabled="checkpointSubmitted"
                    @click="checkpointChoice = oi"
                  >
                    <span class="checkpoint-letter">{{ ['A', 'B', 'C', 'D'][oi] ?? oi + 1 }}</span>
                    <span class="checkpoint-option-text">{{ opt }}</span>
                    <span v-if="checkpointSubmitted && oi === activeCheckpoint.correct_index" class="checkpoint-mark">✓</span>
                    <span v-else-if="checkpointSubmitted && checkpointChoice === oi && oi !== activeCheckpoint.correct_index" class="checkpoint-mark">✕</span>
                  </button>
                </div>

                <div
                  v-if="checkpointSubmitted"
                  class="checkpoint-feedback"
                  :class="activeCheckpointCorrect ? 'is-correct' : 'is-wrong'"
                >
                  <strong v-if="activeCheckpointCorrect">Correct!</strong>
                  <template v-else>
                    <strong>Not quite.</strong>
                    The correct answer is
                    <strong>{{ ['A', 'B', 'C', 'D'][activeCheckpoint.correct_index] }}) {{ activeCheckpoint.options[activeCheckpoint.correct_index] }}</strong>.
                  </template>
                </div>

                <div class="checkpoint-actions">
                  <button
                    v-if="!checkpointSubmitted"
                    type="button"
                    class="btn btn-primary"
                    :disabled="checkpointChoice === null"
                    @click="submitCheckpointAnswer"
                  >
                    Submit answer
                  </button>
                  <button
                    v-else
                    type="button"
                    class="btn btn-primary"
                    @click="continueAfterCheckpoint"
                  >
                    Continue video
                  </button>
                  <button
                    type="button"
                    class="btn btn-ghost checkpoint-rewind-btn"
                    @click="rewindFromCheckpoint(10)"
                  >
                    ⏪ Rewind 10s
                  </button>
                </div>
              </div>
            </div>
          </div>

          <div v-if="hasDocument && activeTab === 'document'" class="document-box">
            <iframe
              :src="documentEmbedUrl(module_.document_url as string, module_.document_type as string)"
              style="width: 100%; height: 100%; border: 0"
            />
          </div>
          <div v-if="!hasVideo && !hasDocument" class="video-box video-placeholder">▶ No learning material attached yet</div>

          <div class="row wrap" style="margin-top: 16px">
            <button v-if="!completed && !hasVideo" class="btn btn-primary" @click="markCompleteManually">
              Mark as reviewed
            </button>
            <span v-if="completed" class="pill pill-teal">✓ Completed</span>
            <span class="sp" />
            <button v-if="prevLesson" class="btn btn-ghost" @click="goLesson(prevLesson)">Previous</button>
            <button v-if="nextLesson" class="btn btn-primary" @click="goLesson(nextLesson)">Next lesson</button>
            <RouterLink v-if="!course" class="btn btn-ghost btn-sm" to="/app/modules">Back to modules</RouterLink>
          </div>
        </div>
      </div>

      <aside v-if="course">
        <div class="card" style="padding: 18px">
          <div class="row" style="margin-bottom: 8px"><h3 style="font-size: 19px">Lessons</h3><span class="sub sp">{{ progress?.done }} of {{ progress?.total }} done</span></div>
          <button
            v-for="(l, i) in course.lessons"
            :key="l.id"
            class="lesson"
            :class="{ on: l.id === module_.id }"
            @click="goLesson(l)"
          >
            <span class="num" :class="{ done: doneIds.has(l.id) }">{{ doneIds.has(l.id) ? '✓' : i + 1 }}</span>
            <span style="text-align: left">
              <b>{{ l.title }}</b>
              <span class="sub" style="display: block">Lesson {{ i + 1 }} · {{ lessonKind(l) }}</span>
            </span>
          </button>
        </div>

        <!-- 100% Course Completion Certificate Badge -->
        <div
          v-if="progress?.status === 'completed'"
          class="card"
          style="padding: 16px; margin-bottom: 16px; border: 1px solid rgba(212, 175, 55, 0.4); background: linear-gradient(145deg, rgba(212, 175, 55, 0.12), rgba(24, 18, 20, 0.88))"
        >
          <div class="row" style="gap: 10px; align-items: center">
            <span style="font-size: 26px">🏆</span>
            <div>
              <b style="display: block; font-size: 13px; color: #f8fafc">100% Completed!</b>
              <span class="sub" style="font-size: 11px; color: #cbd5e1">Official certificate unlocked</span>
            </div>
          </div>
          <button
            class="btn btn-primary btn-sm"
            style="margin-top: 10px; width: 100%; font-size: 12px"
            @click="openCertificate"
          >
            📥 Download PDF Certificate
          </button>
        </div>

        <div class="quiz-card">
          <div class="kicker" style="color: var(--brass)">Check your understanding</div>
          <h3>Practice quiz from this course's question banks</h3>
          <button class="btn quiz-btn" @click="quizOpen = true">Start practice quiz</button>
        </div>
      </aside>
    </div>

    <PracticeQuiz
      v-if="quizOpen && course"
      :course-id="course.dbId"
      :course-title="course.title"
      :lesson-ids="course.lessons.map((l) => l.id)"
      @close="quizOpen = false"
    />
    <CertificateModal v-if="showCertModal && certData" :certificate="certData" :auto-opened="autoOpenedCert" @close="showCertModal = false" />
  </div>
</template>

<style scoped>
.video-stage {
  position: relative;
  width: 100%;
}
.video-stage.is-fullscreen,
.video-stage:fullscreen,
.video-stage:-webkit-full-screen {
  width: 100vw;
  height: 100vh;
  background: #07090f;
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 10px;
  padding: 14px 20px 16px;
  box-sizing: border-box;
}
.video-stage.pseudo-fullscreen {
  position: fixed;
  inset: 0;
  z-index: 9999;
}
.stage-fs-topbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  color: #f8fafc;
  flex: none;
}
.stage-fs-title {
  font-weight: 700;
  font-size: 15px;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}
.stage-fs-exit {
  color: #f8fafc;
  border-color: rgba(255, 255, 255, 0.22);
  background: rgba(255, 255, 255, 0.08);
}
.video-stage.is-fullscreen .video-box {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  height: 100%;
  aspect-ratio: auto;
  border-radius: 10px;
}
.video-stage.is-fullscreen .stage-controls-wrap {
  flex: none;
  background: rgba(15, 18, 28, 0.9);
  border: 1px solid rgba(255, 255, 255, 0.14);
  border-radius: 12px;
  padding: 10px 14px 12px;
  color: #f8fafc;
}
.video-stage.is-fullscreen .stage-controls-wrap .row:first-child {
  margin-top: 0 !important;
}
.video-stage.is-fullscreen .stage-controls-wrap .btn-ghost {
  color: #f8fafc;
  border-color: rgba(255, 255, 255, 0.2);
}
.video-stage.is-fullscreen .stage-controls-wrap .lock-note,
.video-stage.is-fullscreen .stage-controls-wrap .sub {
  color: #cbd5e1;
}
.video-box {
  position: relative;
  aspect-ratio: 16 / 9;
  border-radius: 16px;
  overflow: hidden;
  background: linear-gradient(150deg, #1a1d2b, #0d0f18);
}
.video-cover {
  position: absolute;
  inset: 0;
  cursor: pointer;
  display: grid;
  place-items: center;
  background: transparent;
  transition: background 0.15s ease;
}
.video-cover.paused {
  background: rgba(13, 15, 24, 0.88);
}
.video-cover-play {
  width: 56px;
  height: 56px;
  border-radius: 999px;
  background: var(--blue);
  color: #fff;
  display: grid;
  place-items: center;
  font-size: 20px;
}
.video-fs-fab {
  position: absolute;
  right: 12px;
  bottom: 12px;
  z-index: 2;
  width: 36px;
  height: 36px;
  border-radius: 9px;
  border: 1px solid rgba(255, 255, 255, 0.24);
  background: rgba(10, 12, 20, 0.72);
  color: #ffffff;
  font-size: 16px;
  line-height: 1;
  display: grid;
  place-items: center;
  cursor: pointer;
  transition: background 0.15s ease, transform 0.15s ease;
}
.video-fs-fab:hover {
  background: rgba(221, 51, 51, 0.9);
  transform: scale(1.05);
}
.video-placeholder {
  display: grid;
  place-items: center;
  color: #cfd3e6;
  font-size: 13px;
}
.document-box {
  width: 100%;
  height: min(85vh, 1100px);
  min-height: 420px;
  border-radius: 10px;
  overflow: hidden;
  background: linear-gradient(150deg, #1a1d2b, #0d0f18);
}
@media (max-width: 760px) {
  .document-box {
    height: 70vh;
  }
}
.player-grid {
  display: grid;
  grid-template-columns: minmax(0, 1fr) 360px;
  gap: 18px;
  align-items: start;
}
.player-grid.single {
  grid-template-columns: minmax(0, 760px);
}
@media (max-width: 1000px) {
  .player-grid {
    grid-template-columns: 1fr;
  }
}
.back-link {
  color: var(--accent-text);
  font-weight: 700;
  text-decoration: none;
}
.lock-note {
  margin-left: auto;
  font-size: 12px;
  color: var(--ink-soft);
}
.lesson {
  display: flex;
  gap: 12px;
  align-items: center;
  width: 100%;
  padding: 10px;
  border: 0;
  border-radius: 12px;
  background: none;
  color: var(--ink);
  font: inherit;
  cursor: pointer;
}
.lesson:hover {
  background: var(--surface-sunken);
}
.lesson.on {
  background: var(--blue-soft);
}
.num {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  display: grid;
  place-items: center;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-weight: 800;
  font-size: 13px;
  background: var(--surface-sunken);
  flex: none;
}
.num.done {
  background: var(--teal);
  color: #fff;
}
.lesson.on .num {
  background: var(--blue);
  color: #fff;
}
.quiz-card {
  background: linear-gradient(155deg, #1b1518, #120f11);
  border: 1px solid rgba(221, 51, 51, 0.28);
  color: #fff;
  border-radius: 20px;
  padding: 22px;
  margin-top: 16px;
}
.quiz-card h3 {
  font-size: 19px;
  margin: 6px 0 16px;
}
.quiz-btn {
  width: 100%;
  justify-content: center;
  background: var(--accent);
  color: #fff;
}
.quiz-btn:hover {
  background: var(--accent-hover);
}
.num-font {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
}
.video-progress-track {
  cursor: pointer;
  flex: 1;
  position: relative;
  height: 10px;
  border-radius: 99px;
  overflow: visible;
  background: rgba(255, 255, 255, 0.08);
}
.video-progress-fills {
  position: absolute;
  inset: 0;
  border-radius: 99px;
  overflow: hidden;
  pointer-events: none;
}
.checkpoint-marker {
  position: absolute;
  top: 50%;
  width: 12px;
  height: 12px;
  border-radius: 50%;
  transform: translate(-50%, -50%);
  background: #d4af37;
  border: 2px solid #0d0f18;
  box-shadow: 0 0 0 1px rgba(212, 175, 55, 0.5);
  z-index: 2;
  pointer-events: auto;
  transition: transform 0.15s ease, background 0.15s ease;
}
.checkpoint-marker.answered {
  background: #10b981;
  box-shadow: 0 0 0 1px rgba(16, 185, 129, 0.5);
}
.checkpoint-marker.active {
  transform: translate(-50%, -50%) scale(1.3);
  box-shadow: 0 0 0 3px rgba(212, 175, 55, 0.45);
}
.progress-meta-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 6px;
}
.checkpoint-status {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
  font-weight: 600;
  color: var(--brass);
  white-space: nowrap;
}
.video-stage.is-fullscreen .checkpoint-status {
  color: #f4d36e;
}
.checkpoint-dot-legend {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: #d4af37;
  display: inline-block;
}
.checkpoint-overlay {
  position: absolute;
  inset: 0;
  z-index: 30;
  display: grid;
  place-items: center;
  padding: 16px;
  border-radius: 16px;
  background: rgba(7, 9, 15, 0.96);
  backdrop-filter: blur(8px);
}
.video-stage.is-fullscreen .checkpoint-overlay {
  border-radius: 0;
  padding: 24px;
}
.checkpoint-card {
  width: min(560px, 100%);
  max-height: 100%;
  overflow-y: auto;
  border-radius: 16px;
  padding: 22px 24px;
  background: linear-gradient(160deg, #1d1519, #100d12);
  border: 1px solid rgba(212, 175, 55, 0.42);
  box-shadow: 0 24px 60px rgba(0, 0, 0, 0.65);
  color: #f8fafc;
}
.checkpoint-card-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  margin-bottom: 10px;
}
.checkpoint-kicker {
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 11.5px;
  font-weight: 700;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: #f4d36e;
}
.checkpoint-paused-label {
  font-size: 11.5px;
  color: #cbd5e1;
}
.checkpoint-question {
  font-size: 18px;
  line-height: 1.4;
  font-weight: 700;
  color: #f8fafc;
  margin: 0 0 16px;
}
.checkpoint-options {
  display: grid;
  gap: 8px;
}
.checkpoint-option {
  display: flex;
  align-items: center;
  gap: 10px;
  width: 100%;
  text-align: left;
  padding: 11px 13px;
  border-radius: 10px;
  border: 1px solid rgba(255, 255, 255, 0.16);
  background: rgba(255, 255, 255, 0.05);
  color: #f8fafc;
  font: inherit;
  font-size: 14px;
  cursor: pointer;
  transition: background 0.14s ease, border-color 0.14s ease;
}
.checkpoint-option:hover:not(:disabled) {
  background: rgba(255, 255, 255, 0.1);
  border-color: rgba(212, 175, 55, 0.55);
}
.checkpoint-option.selected {
  border-color: #d4af37;
  background: rgba(212, 175, 55, 0.18);
}
.checkpoint-option.correct {
  border-color: #10b981;
  background: rgba(16, 185, 129, 0.22);
}
.checkpoint-option.wrong {
  border-color: #ef4444;
  background: rgba(239, 68, 68, 0.22);
}
.checkpoint-option:disabled {
  cursor: default;
}
.checkpoint-letter {
  width: 24px;
  height: 24px;
  border-radius: 6px;
  background: rgba(255, 255, 255, 0.12);
  display: grid;
  place-items: center;
  font-family: var(--font-numeric);
  font-weight: 700;
  font-size: 12px;
  flex: none;
}
.checkpoint-option-text {
  flex: 1;
}
.checkpoint-mark {
  font-weight: 800;
  font-size: 14px;
  flex: none;
}
.checkpoint-feedback {
  margin-top: 14px;
  padding: 10px 12px;
  border-radius: 10px;
  font-size: 13.5px;
  line-height: 1.4;
}
.checkpoint-feedback.is-correct {
  background: rgba(16, 185, 129, 0.16);
  border: 1px solid rgba(16, 185, 129, 0.45);
  color: #a7f3d0;
}
.checkpoint-feedback.is-wrong {
  background: rgba(239, 68, 68, 0.16);
  border: 1px solid rgba(239, 68, 68, 0.45);
  color: #fecaca;
}
.checkpoint-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 16px;
}
.checkpoint-rewind-btn {
  color: #f8fafc;
  border-color: rgba(255, 255, 255, 0.22);
}
</style>
