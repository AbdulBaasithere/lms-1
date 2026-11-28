export interface QuizGeneratedQuestion {
  question: string
  options: string[]
  correct_index: number
  difficulty: 'easy' | 'medium' | 'hard'
}

export interface QuizGenerateResult {
  questions?: QuizGeneratedQuestion[]
  model?: string
  error?: string
  code?: string
}

export type EndpointClassification =
  | { kind: 'ok'; body: QuizGenerateResult }
  | { kind: 'json_error'; status: number; body: QuizGenerateResult }
  | { kind: 'not_hosted'; status: number; reason: string }
  | { kind: 'non_json_error'; status: number; message: string }

export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen'
export const FALLBACK_GEMINI_MODELS = [
  'gemini-3.1-flash-lite',
  'gemini-2.5-flash',
  'gemini-2.5-flash-lite',
] as const

export const DEPRECATED_GEMINI_MODELS = new Set([
  'gemini-1.5-flash',
  'gemini-1.5-pro',
  'gemini-pro',
  'gemini-2.0-flash',
  'gemini-2.0-pro',
  'gemini-2.0-flash-thinking',
])

const PLACEHOLDER_KEY_PATTERN =
  /placeholder|my[_-]?gemini[_-]?api[_-]?key|your[_-]?api[_-]?key|your[_-]?gemini[_-]?key|changeme|example|replace[_-]?me|insert[_-]?key/i

export function isPlaceholderGeminiKey(rawVal?: string): boolean {
  const trimmed = (rawVal ?? '').trim()
  if (!trimmed) return false
  return PLACEHOLDER_KEY_PATTERN.test(trimmed)
}

export function resolveGeminiModel(raw: string | undefined): string {
  const candidate = (raw ?? '').trim().replace(/^models\//i, '')
  if (!candidate || /\s/.test(candidate) || !/^gemini-[a-z0-9][a-z0-9._-]*$/i.test(candidate)) {
    return DEFAULT_GEMINI_MODEL
  }
  if (DEPRECATED_GEMINI_MODELS.has(candidate.toLowerCase())) {
    return DEFAULT_GEMINI_MODEL
  }
  return candidate
}

export function buildGeminiModelList(raw: string | undefined): string[] {
  const primary = resolveGeminiModel(raw)
  return Array.from(new Set([primary, ...FALLBACK_GEMINI_MODELS]))
}

export function supportsThinkingLevel(model: string): boolean {
  const normalized = model.trim().toLowerCase().replace(/^models\//, '')
  return normalized.startsWith('gemini-3') || normalized.startsWith('gemini-4')
}

export function isSafePublicDocumentUrl(rawUrl: string): boolean {
  const trimmed = rawUrl.trim()
  if (!trimmed) return false
  let parsed: URL
  try {
    parsed = new URL(trimmed)
  } catch {
    return false
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return false
  const host = parsed.hostname.toLowerCase()
  if (!host) return false
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return false
  }
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4Match) {
    const a = Number(ipv4Match[1])
    const b = Number(ipv4Match[2])
    if (a === 127 || a === 10 || a === 0) return false
    if (a === 169 && b === 254) return false
    if (a === 172 && b >= 16 && b <= 31) return false
    if (a === 192 && b === 168) return false
  }
  return true
}

export function parseQuizJson(text: string): unknown {
  const cleaned = text.trim().replace(/^```(?:json)?\s*/i, '').replace(/```$/, '').trim()
  return JSON.parse(cleaned)
}

export function validateGeneratedQuestions(raw: unknown, expectedCount = 15): QuizGeneratedQuestion[] {
  if (!Array.isArray(raw)) throw new Error('Reply was not a list')
  const out: QuizGeneratedQuestion[] = []
  for (const item of raw) {
    const q = item as Partial<QuizGeneratedQuestion>
    if (typeof q.question !== 'string' || !q.question.trim()) throw new Error('A question was empty')
    if (!Array.isArray(q.options) || q.options.length !== 4 || q.options.some((o) => typeof o !== 'string' || !o.trim())) {
      throw new Error('A question did not have exactly 4 options')
    }
    if (!Number.isInteger(q.correct_index) || q.correct_index! < 0 || q.correct_index! > 3) {
      throw new Error('A question had no valid correct answer')
    }
    const lowered = q.options.map((o) => o.trim().toLowerCase())
    if (lowered.some((o) => o.startsWith('all of the above') || o.startsWith('none of the above'))) {
      throw new Error('Used an "all/none of the above" option')
    }
    out.push({
      question: q.question.trim(),
      options: q.options.map((o) => o.trim()),
      correct_index: q.correct_index!,
      difficulty: q.difficulty === 'easy' || q.difficulty === 'hard' ? q.difficulty : 'medium',
    })
  }
  const minRequired = Math.max(1, Math.min(expectedCount, Math.floor(expectedCount * 0.6)))
  if (out.length < minRequired) throw new Error(`Only ${out.length} questions came back`)
  return out
}

export function balanceGeneratedAnswers(questions: QuizGeneratedQuestion[]): QuizGeneratedQuestion[] {
  const slots = questions.map((_, i) => i % 4)
  for (let i = slots.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1))
    ;[slots[i], slots[j]] = [slots[j]!, slots[i]!]
  }
  return questions.map((q, i) => {
    const target = slots[i]!
    const options = [...q.options]
    ;[options[q.correct_index], options[target]] = [options[target]!, options[q.correct_index]!]
    return { ...q, options, correct_index: target }
  })
}

export function classifyEndpointResponse(
  status: number,
  contentType: string,
  rawText: string,
): EndpointClassification {
  const ct = contentType.toLowerCase()
  const looksLikeJson = ct.includes('application/json') || rawText.trim().startsWith('{')

  if (looksLikeJson) {
    try {
      const parsed = JSON.parse(rawText) as QuizGenerateResult
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (status >= 200 && status < 300 && Array.isArray(parsed.questions)) {
          return { kind: 'ok', body: parsed }
        }
        return { kind: 'json_error', status, body: parsed }
      }
    } catch {
      // Fall through to non-JSON handling below
    }
  }

  // 404 or SPA HTML 200 fallback means this deployment does not serve that route
  if (status === 404 || (status >= 200 && status < 300)) {
    return {
      kind: 'not_hosted',
      status,
      reason: status === 404 ? 'Endpoint not found (404)' : 'Static HTML returned instead of JSON API response',
    }
  }

  const snippet = rawText
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 140)

  if (status === 502 || status === 503 || status === 504) {
    return {
      kind: 'non_json_error',
      status,
      message: `Question generator server returned HTTP ${status} (the server may still be starting or timed out waiting for AI). Please wait a moment and try again.`,
    }
  }

  return {
    kind: 'non_json_error',
    status,
    message: `Question generator endpoint returned HTTP ${status}${snippet ? `: ${snippet}` : '.'}`,
  }
}

export interface EndpointAttemptDiagnostic {
  endpoint: string
  status?: number
  reason: string
}

export function formatBackendFailureMessage(attempts: EndpointAttemptDiagnostic[]): string {
  const serverFailure = attempts.find((a) => typeof a.status === 'number' && a.status >= 500)
  if (serverFailure) {
    return serverFailure.reason
  }

  const timeoutFailure = attempts.find((a) => /timed out/i.test(a.reason))
  if (timeoutFailure) {
    return 'The question generator timed out before completing. Try reducing the question count or pasting a shorter transcript.'
  }

  return 'Could not reach any question generator backend (/api/generate-questions or /.netlify/functions/generate-questions). Verify your server or Netlify Functions deployment.'
}
