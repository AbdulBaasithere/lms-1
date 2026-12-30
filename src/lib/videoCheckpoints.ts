export interface VideoCheckpointSource {
  id: number
  question: string
  options: string[]
  correct_index: number
  video_timestamp_seconds?: number | null
}

export interface VideoCheckpoint {
  id: number
  question: string
  options: string[]
  correct_index: number
  timestampSeconds: number
}

export interface ParseTimestampResult {
  seconds: number | null
  error?: string
}

export function parseTimestampToSeconds(raw: string | number | null | undefined): ParseTimestampResult {
  if (raw === null || raw === undefined) return { seconds: null }
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw < 0) {
      return { seconds: null, error: 'Timestamp must be 0 or greater.' }
    }
    return { seconds: Math.floor(raw) }
  }

  const text = raw.trim()
  if (!text) return { seconds: null }

  if (/^\d+$/.test(text)) {
    const secs = Number(text)
    if (!Number.isFinite(secs) || secs < 0) {
      return { seconds: null, error: 'Enter a valid non-negative timestamp.' }
    }
    return { seconds: Math.floor(secs) }
  }

  const parts = text.split(':')
  if (parts.length !== 2 && parts.length !== 3) {
    return { seconds: null, error: 'Use MM:SS (e.g. 1:30), HH:MM:SS, or seconds.' }
  }

  if (parts.some((p) => !/^\d+$/.test(p.trim()))) {
    return { seconds: null, error: 'Use digits only — e.g. 1:30 or 01:02:15.' }
  }

  const nums = parts.map((p) => Number(p.trim()))
  if (nums.length === 2) {
    const [minutes, seconds] = nums as [number, number]
    if (seconds >= 60) {
      return { seconds: null, error: 'Seconds must be between 00 and 59.' }
    }
    return { seconds: minutes * 60 + seconds }
  }

  const [hours, minutes, seconds] = nums as [number, number, number]
  if (minutes >= 60 || seconds >= 60) {
    return { seconds: null, error: 'Minutes and seconds must be between 00 and 59.' }
  }
  return { seconds: hours * 3600 + minutes * 60 + seconds }
}

export function formatTimestampSeconds(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return ''
  }
  const total = Math.floor(seconds)
  const hrs = Math.floor(total / 3600)
  const mins = Math.floor((total % 3600) / 60)
  const secs = total % 60
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`
  }
  return `${mins}:${String(secs).padStart(2, '0')}`
}

export function extractVideoCheckpoints(questions: readonly VideoCheckpointSource[]): VideoCheckpoint[] {
  return questions
    .filter(
      (q): q is VideoCheckpointSource & { video_timestamp_seconds: number } =>
        typeof q.video_timestamp_seconds === 'number' &&
        Number.isFinite(q.video_timestamp_seconds) &&
        q.video_timestamp_seconds >= 0 &&
        Array.isArray(q.options) &&
        q.options.length > 0,
    )
    .map((q) => ({
      id: q.id,
      question: q.question,
      options: [...q.options],
      correct_index: q.correct_index,
      timestampSeconds: Math.floor(q.video_timestamp_seconds),
    }))
    .sort((a, b) => a.timestampSeconds - b.timestampSeconds || a.id - b.id)
}

export function findDueCheckpoint(params: {
  checkpoints: readonly VideoCheckpoint[]
  currentTime: number
  answeredIds: ReadonlySet<number>
  skipCompleted?: boolean
}): VideoCheckpoint | null {
  const { checkpoints, currentTime, answeredIds, skipCompleted = false } = params
  if (skipCompleted || !checkpoints.length || !Number.isFinite(currentTime)) return null
  for (const cp of checkpoints) {
    if (answeredIds.has(cp.id)) continue
    if (currentTime >= cp.timestampSeconds) {
      return cp
    }
  }
  return null
}

export function getCheckpointMarkerPct(timestampSeconds: number, durationSeconds: number): number | null {
  if (
    !Number.isFinite(timestampSeconds) ||
    !Number.isFinite(durationSeconds) ||
    timestampSeconds < 0 ||
    durationSeconds <= 0
  ) {
    return null
  }
  return Math.max(0, Math.min(100, (timestampSeconds / durationSeconds) * 100))
}

export function isMissingTimestampColumnError(
  err: { code?: string | null; message?: string | null } | null | undefined,
): boolean {
  if (!err) return false
  const msg = (err.message ?? '').toLowerCase()
  return (
    (err.code === '42703' || err.code === 'PGRST204' || msg.includes('schema cache') || msg.includes('column')) &&
    msg.includes('video_timestamp_seconds')
  )
}
