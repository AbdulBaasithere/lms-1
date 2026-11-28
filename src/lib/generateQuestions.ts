import { supabase } from '@/lib/supabase'
import {
  classifyEndpointResponse,
  formatBackendFailureMessage,
  type EndpointAttemptDiagnostic,
  type QuizGenerateResult,
  type QuizGeneratedQuestion,
} from '@/lib/quizGenHelpers'

export type DifficultyMode = 'mixed' | 'easy' | 'medium' | 'hard'

export interface QuizGenerationOptions {
  questionCount?: number
  difficultyMode?: DifficultyMode
  customInstructions?: string
}

export type GeneratedQuestion = QuizGeneratedQuestion
export type GenerateResult = QuizGenerateResult

const REQUEST_TIMEOUT_MS = 55_000

async function getValidAccessToken(forceRefresh = false): Promise<string | null> {
  if (!forceRefresh) {
    const { data } = await supabase.auth.getSession()
    const session = data.session
    if (session?.access_token) {
      const expiresAtSec = session.expires_at ?? 0
      const nowSec = Math.floor(Date.now() / 1000)
      if (!expiresAtSec || expiresAtSec - nowSec > 60) {
        return session.access_token
      }
    }
  }

  const { data: refreshed } = await supabase.auth.refreshSession()
  return refreshed.session?.access_token ?? null
}

async function postGenerateEndpoint(
  url: string,
  token: string,
  payload: { moduleId: number; transcript: string; options?: QuizGenerationOptions },
) {
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(payload),
      signal: controller.signal,
    })

    const rawText = await res.text()
    const contentType = res.headers.get('content-type') || ''
    return classifyEndpointResponse(res.status, contentType, rawText)
  } finally {
    clearTimeout(timeoutId)
  }
}

export async function generateQuestions(
  moduleId: number,
  transcript = '',
  options: QuizGenerationOptions = {},
): Promise<GenerateResult> {
  let token = await getValidAccessToken(false)
  if (!token) {
    return { error: 'Your session expired. Please sign in again and retry.', code: 'unauthenticated' }
  }

  const endpoints = ['/api/generate-questions', '/.netlify/functions/generate-questions']
  const diagnostics: EndpointAttemptDiagnostic[] = []
  let retriedAuth = false

  for (const endpoint of endpoints) {
    try {
      let classified = await postGenerateEndpoint(endpoint, token, { moduleId, transcript, options })

      if (classified.kind === 'json_error' && classified.status === 401 && !retriedAuth) {
        retriedAuth = true
        const freshToken = await getValidAccessToken(true)
        if (freshToken) {
          token = freshToken
          classified = await postGenerateEndpoint(endpoint, token, { moduleId, transcript, options })
        }
      }

      if (classified.kind === 'ok') {
        return { questions: classified.body.questions, model: classified.body.model }
      }

      if (classified.kind === 'json_error') {
        return {
          error: classified.body.error ?? `Question generator returned HTTP ${classified.status}.`,
          code: classified.body.code,
        }
      }

      if (classified.kind === 'non_json_error') {
        diagnostics.push({ endpoint, status: classified.status, reason: classified.message })
        continue
      }

      diagnostics.push({ endpoint, status: classified.status, reason: classified.reason })
    } catch (err) {
      const msg =
        err instanceof Error && err.name === 'AbortError'
          ? 'Request timed out waiting for the question generator.'
          : err instanceof Error
            ? err.message
            : String(err)
      diagnostics.push({ endpoint, reason: msg })
    }
  }

  return {
    error: formatBackendFailureMessage(diagnostics),
    code: 'network',
  }
}
