// Netlify Function — drafts a multiple-choice quiz question bank for a module from its uploaded material
// using Google Gemini. Runs server-side so the API key never reaches the browser.
//
// Environment variables (Netlify → Site configuration → Environment variables):
//   GEMINI_API_KEY             API key from https://aistudio.google.com/apikey
//   GEMINI_MODEL               optional, defaults to gemini-4-hydrogen
//   SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY   (already set for the invite function)
//
// Material handling:
//   PDF            sent to Gemini as-is (it reads text and scanned pages)
//   DOCX / PPTX    text pulled out of the file's XML here, then sent as text
//   YouTube video  sent to Gemini as a video URL; if that fails, the admin pastes a transcript instead

import { createClient } from '@supabase/supabase-js'
import JSZip from 'jszip'
import { GoogleGenAI, ThinkingLevel, Type, type Part as GenAiPart } from '@google/genai'
import {
  balanceGeneratedAnswers,
  buildGeminiModelList,
  isPlaceholderGeminiKey,
  isSafePublicDocumentUrl,
  parseQuizJson,
  supportsThinkingLevel,
  validateGeneratedQuestions,
} from '../../src/lib/quizGenHelpers.js'

const SYSTEM_PROMPT = `You are an expert instructional designer who writes high-quality multiple-choice quiz questions for an online learning platform.

Rules you must always follow:
1. Use ONLY information found in the provided material. Never add outside facts.
2. Each question has exactly 4 options (A, B, C, D) and exactly ONE correct answer.
3. Wrong options must be plausible but clearly incorrect according to the material.
4. Do not use "All of the above" or "None of the above".
5. Spread correct answers evenly across A, B, C and D. Do not favor one letter.
6. Cover the whole material, not just the beginning.
7. Write questions in clear, simple English.
8. Respond with ONLY valid JSON. No markdown, no code fences, no extra text.`

interface QuizGenOptions {
  questionCount?: number
  difficultyMode?: 'mixed' | 'easy' | 'medium' | 'hard'
  customInstructions?: string
}

function buildUserPrompt(opts?: QuizGenOptions): { count: number; prompt: string } {
  const count = Math.min(30, Math.max(3, Math.round(Number(opts?.questionCount) || 15)))
  const mode = opts?.difficultyMode
  let diffLine = 'Mix difficulty evenly across easy, medium, and hard.'
  if (mode === 'easy') diffLine = 'Focus primarily on easy (foundational recall) questions.'
  else if (mode === 'medium') diffLine = 'Focus primarily on medium (applied understanding) questions.'
  else if (mode === 'hard') diffLine = 'Focus primarily on hard (scenario and analysis) questions.'
  const custom = typeof opts?.customInstructions === 'string' ? opts.customInstructions.trim().slice(0, 1000) : ''
  const customLine = custom ? `\nAdmin customization instructions: ${custom}` : ''
  return {
    count,
    prompt: `Write ${count} multiple-choice questions from the material provided. ${diffLine}${customLine}\nReturn a JSON array where each item is {"question": string, "options": [4 strings], "correct_index": 0-3, "difficulty": "easy" | "medium" | "hard"}.`,
  }
}

const MAX_INLINE_BYTES = 18 * 1024 * 1024
const MAX_TEXT_CHARS = 120_000
const GEMINI_ATTEMPT_TIMEOUT_MS = 12_000
const NETLIFY_OVERALL_BUDGET_MS = 23_000

type Part = { text: string } | { inline_data: { mime_type: string; data: string } } | { file_data: { file_uri: string } }

class UserFacingError extends Error {
  code: string
  status: number
  constructor(message: string, code: string, status = 422) {
    super(message)
    this.code = code
    this.status = status
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s`)), ms)
      }),
    ])
  } finally {
    if (timer) clearTimeout(timer)
  }
}

function decodeXmlText(xml: string, tag: string): string {
  const re = new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`, 'g')
  const out: string[] = []
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) out.push(m[1])
  return out
    .join(' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
}

async function extractOfficeText(bytes: ArrayBuffer, type: string): Promise<string> {
  const zip = await JSZip.loadAsync(bytes)
  if (type === 'docx') {
    const xml = await zip.file('word/document.xml')?.async('string')
    if (!xml) return ''
    // Paragraph breaks keep sentences from running together.
    return xml
      .split('</w:p>')
      .map((p) => decodeXmlText(p, 'w:t'))
      .filter(Boolean)
      .join('\n')
  }
  const slideNames = Object.keys(zip.files)
    .filter((n) => /^ppt\/slides\/slide\d+\.xml$/.test(n))
    .sort((a, b) => Number(a.match(/\d+/)![0]) - Number(b.match(/\d+/)![0]))
  const slides: string[] = []
  for (const name of slideNames) {
    const xml = await zip.file(name)!.async('string')
    const text = xml
      .split('</a:p>')
      .map((p) => decodeXmlText(p, 'a:t'))
      .filter(Boolean)
      .join('\n')
    if (text) slides.push(`Slide ${slides.length + 1}:\n${text}`)
  }
  return slides.join('\n\n')
}

async function materialParts(
  mod: {
    youtube_id: string | null
    document_url: string | null
    document_type: string | null
    video_url?: string | null
  },
  transcript: string,
): Promise<Part[]> {
  if (transcript.trim()) {
    return [{ text: `MATERIAL (video transcript):\n${transcript.trim().slice(0, MAX_TEXT_CHARS)}` }]
  }

  const parts: Part[] = []

  if (mod.youtube_id) {
    const id = extractYoutubeId(mod.youtube_id)
    if (!id) {
      throw new UserFacingError(
        "This module's YouTube ID doesn't look valid. Re-save the module with the 11-character ID or the full video link.",
        'bad_youtube_id',
      )
    }
    parts.push({ file_data: { file_uri: `https://www.youtube.com/watch?v=${id}` } })
  }

  if (mod.document_url && mod.document_type) {
    if (!isSafePublicDocumentUrl(mod.document_url)) {
      throw new UserFacingError('Document URL is invalid or points to a restricted network host.', 'invalid_document_url', 400)
    }
    let res: globalThis.Response
    try {
      res = await fetch(mod.document_url, { signal: AbortSignal.timeout(15_000) })
    } catch {
      throw new UserFacingError('Timed out or failed while downloading the uploaded file.', 'fetch_failed', 502)
    }
    if (!res.ok) throw new UserFacingError('Could not download the uploaded file.', 'fetch_failed', 502)
    const bytes = await res.arrayBuffer()
    const type = mod.document_type

    if (type === 'pdf') {
      if (bytes.byteLength > MAX_INLINE_BYTES) {
        throw new UserFacingError('This PDF is over 18 MB — too large to read. Compress it or split it.', 'too_large')
      }
      parts.push({ inline_data: { mime_type: 'application/pdf', data: Buffer.from(bytes).toString('base64') } })
    } else if (type === 'docx' || type === 'pptx') {
      let text = ''
      try {
        text = (await extractOfficeText(bytes, type)).trim()
      } catch {
        throw new UserFacingError(
          `Could not read text from this ${type.toUpperCase()} file. Make sure it is a valid, unencrypted ${type.toUpperCase()} file.`,
          'unreadable',
        )
      }
      if (text.length < 200) {
        throw new UserFacingError('Not enough readable text found in this file (images and charts are not read).', 'no_text')
      }
      parts.push({ text: `MATERIAL (${type.toUpperCase()} text):\n${text.slice(0, MAX_TEXT_CHARS)}` })
    } else if (!parts.length) {
      throw new UserFacingError(
        `Old ${type.toUpperCase()} files can't be read automatically. Re-save it as ${type === 'doc' ? 'DOCX' : 'PPTX'} or PDF and upload again.`,
        'unsupported_type',
      )
    }
  }

  if (!parts.length && mod.video_url) {
    throw new UserFacingError(
      'Uploaded videos do not include an automatic transcript. Paste the video transcript below and click Generate questions.',
      'need_transcript',
    )
  }

  if (!parts.length) {
    throw new UserFacingError('This module has no video or document yet.', 'no_material')
  }

  return parts
}

function extractYoutubeId(raw: string): string | null {
  const v = raw.trim()
  if (/^[\w-]{11}$/.test(v)) return v
  const m = v.match(/(?:v=|youtu\.be\/|embed\/|shorts\/|live\/)([\w-]{11})/)
  return m ? m[1] : null
}

function toGenAiParts(parts: Part[]): GenAiPart[] {
  return parts.map((p) => {
    if ('text' in p) return { text: p.text }
    if ('inline_data' in p) return { inlineData: { mimeType: p.inline_data.mime_type, data: p.inline_data.data } }
    return { fileData: { fileUri: p.file_data.file_uri } }
  })
}

async function callGemini(parts: Part[], apiKey: string, modelList: string[], userPrompt: string): Promise<{ text: string; model: string }> {
  const ai = new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  })

  const startedAt = Date.now()
  let lastErr: unknown = null
  for (const activeModel of modelList) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remainingBudgetMs = NETLIFY_OVERALL_BUDGET_MS - (Date.now() - startedAt)
      if (remainingBudgetMs <= 1500) {
        throw new UserFacingError(
          'Question generation took too long while waiting on AI models. Try fewer questions or paste a shorter transcript.',
          'service_unavailable',
          503,
        )
      }
      const callTimeoutMs = Math.min(GEMINI_ATTEMPT_TIMEOUT_MS, remainingBudgetMs)

      try {
        const response = await withTimeout(
          ai.models.generateContent({
            model: activeModel,
            contents: { parts: [...toGenAiParts(parts), { text: userPrompt }] },
            config: {
              systemInstruction: SYSTEM_PROMPT,
              responseMimeType: 'application/json',
              ...(supportsThinkingLevel(activeModel)
                ? { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } }
                : {}),
              responseSchema: {
                type: Type.ARRAY,
                items: {
                  type: Type.OBJECT,
                  properties: {
                    question: { type: Type.STRING },
                    options: { type: Type.ARRAY, items: { type: Type.STRING } },
                    correct_index: { type: Type.INTEGER },
                    difficulty: { type: Type.STRING, enum: ['easy', 'medium', 'hard'] },
                  },
                  required: ['question', 'options', 'correct_index', 'difficulty'],
                },
              },
            },
          }),
          callTimeoutMs,
          `Gemini (${activeModel})`,
        )
        const text = (response.text ?? '').trim()
        if (!text) throw new UserFacingError('Gemini returned nothing for this material.', 'empty', 422)
        return { text, model: activeModel }
      } catch (err) {
        lastErr = err
        const message = err instanceof Error ? err.message : String(err)
        if (/503|UNAVAILABLE|high demand|overloaded|404|NOT_FOUND|500|INTERNAL|timed out/i.test(message)) {
          if (attempt === 0 && !/404|NOT_FOUND|timed out/i.test(message)) {
            await new Promise((r) => setTimeout(r, 900))
            continue
          }
          break
        }
        throw err
      }
    }
  }

  try {
    throw lastErr ?? new Error('Gemini request failed')
  } catch (err) {
    if (err instanceof UserFacingError) throw err
    const message = err instanceof Error ? err.message : String(err)
    console.error('Gemini error:', message)
    if (/503|UNAVAILABLE|high demand|overloaded|timed out/i.test(message)) {
      throw new UserFacingError(
        'All AI models are temporarily busy or slow to respond. Please wait a few seconds and try again.',
        'service_unavailable',
        503,
      )
    }
    if (/429|RESOURCE_EXHAUSTED|quota/i.test(message)) {
      throw new UserFacingError(
        'Gemini quota or rate limit reached. Nothing was lost — wait about a minute and try again.',
        'rate_limit',
        429,
      )
    }
    if (/403|PERMISSION_DENIED|API_KEY_INVALID|api key/i.test(message)) {
      throw new UserFacingError('The Gemini API key is invalid or missing.', 'bad_key', 500)
    }
    if (/404|NOT_FOUND/i.test(message)) {
      throw new UserFacingError('No configured Gemini model was available for this key.', 'bad_model', 500)
    }
    if (/400|transcript|caption|unavailable/i.test(message)) {
      throw new UserFacingError(`Gemini could not read this material: ${message}`, 'unreadable', 422)
    }
    throw new UserFacingError(`Gemini error: ${message.slice(0, 240)}`, 'upstream', 502)
  }
}

export default async (req: Request) => {
  const supabaseUrl = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim()
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim()
  const rawGeminiKey = (process.env.GEMINI_API_KEY || process.env.API_KEY || '').trim()
  const geminiKey = rawGeminiKey && !isPlaceholderGeminiKey(rawGeminiKey) ? rawGeminiKey : ''

  if (req.method === 'GET') {
    const ok = Boolean(geminiKey && supabaseUrl && (serviceRoleKey || anonKey))
    return json(
      {
        ok,
        geminiConfigured: Boolean(geminiKey),
        supabaseConfigured: Boolean(supabaseUrl && (serviceRoleKey || anonKey)),
      },
      ok ? 200 : 503,
    )
  }

  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405)

  try {
    if (!supabaseUrl || (!serviceRoleKey && !anonKey)) {
      return json({ error: 'Server is not configured yet.', code: 'not_configured' }, 500)
    }
    if (!geminiKey) {
      return json({ error: "Question generation isn't set up yet — add GEMINI_API_KEY.", code: 'not_configured' }, 500)
    }

    const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Missing auth token' }, 401)

    const admin = serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey)
      : createClient(supabaseUrl, anonKey, { global: { headers: { Authorization: `Bearer ${token}` } } })
    const { data: userData, error: userError } = await admin.auth.getUser(token)
    if (userError || !userData.user) return json({ error: 'Invalid session' }, 401)
    const { data: caller } = await admin.from('profiles').select('role').eq('id', userData.user.id).maybeSingle()
    if (caller?.role !== 'admin') return json({ error: 'Admins only' }, 403)

    let moduleId: number
    let transcript = ''
    let options: QuizGenOptions | undefined
    try {
      const body = (await req.json()) as { moduleId?: number; transcript?: string; options?: QuizGenOptions }
      moduleId = Number(body.moduleId)
      transcript = typeof body.transcript === 'string' ? body.transcript : ''
      options = body.options
    } catch {
      return json({ error: 'Invalid request body' }, 400)
    }
    if (!Number.isFinite(moduleId) || moduleId <= 0) return json({ error: 'moduleId is required' }, 400)

    const { data: mod, error: modErr } = await admin
      .from('modules')
      .select('youtube_id, document_url, document_type')
      .eq('id', moduleId)
      .maybeSingle()
    if (modErr) return json({ error: modErr.message, code: 'db_error' }, 500)
    if (!mod) return json({ error: 'Module not found' }, 404)

    let uploadedVideoUrl: string | null = null
    if (!mod.youtube_id && !mod.document_url && !transcript.trim()) {
      try {
        const { data: videoFiles } = await admin.storage
          .from('module-materials')
          .list(`${moduleId}/videos`, { limit: 5 })
        if (videoFiles?.length) {
          uploadedVideoUrl = `${moduleId}/videos/${videoFiles[0]!.name}`
        }
      } catch {
        // Non-fatal
      }
    }

    const modelList = buildGeminiModelList(process.env.GEMINI_MODEL)
    const { count: expectedCount, prompt: userPrompt } = buildUserPrompt(options)

    try {
      const parts = await materialParts({ ...mod, video_url: uploadedVideoUrl }, transcript)
      const { text: reply, model } = await callGemini(parts, geminiKey, modelList, userPrompt)
      const questions = balanceGeneratedAnswers(validateGeneratedQuestions(parseQuizJson(reply), expectedCount))
      return json({ questions, model })
    } catch (e) {
      if (e instanceof UserFacingError) {
        if (e.code === 'unreadable' && mod.youtube_id && !transcript.trim()) {
          return json(
            {
              error:
                "Couldn't read this video automatically (it may be private or have no captions). Paste its transcript below and try again.",
              code: 'need_transcript',
            },
            422,
          )
        }
        return json({ error: e.message, code: e.code }, e.status)
      }
      const msg = e instanceof Error ? e.message : String(e)
      return json({ error: `Something went wrong while generating questions: ${msg.slice(0, 180)}`, code: 'unknown' }, 500)
    }
  } catch (outerErr) {
    const msg = outerErr instanceof Error ? outerErr.message : String(outerErr)
    return json({ error: `Question generator failed unexpectedly: ${msg.slice(0, 180)}`, code: 'server_error' }, 500)
  }
}
