import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import generateQuestionsVercelHandler from '../api/generate-questions'
import diagnosticsVercelHandler from '../api/diagnostics/env'
import { type NodeIncomingRequest } from '../api/_nodeAdapter'
import {
  balanceGeneratedAnswers,
  buildGeminiModelList,
  classifyEndpointResponse,
  DEFAULT_GEMINI_MODEL,
  formatBackendFailureMessage,
  isPlaceholderGeminiKey,
  isSafePublicDocumentUrl,
  parseQuizJson,
  resolveGeminiModel,
  supportsThinkingLevel,
  validateGeneratedQuestions,
} from '../src/lib/quizGenHelpers'

function createMockReqRes(opts: {
  method: string
  url: string
  headers?: Record<string, string>
  body?: unknown
  rawStreamBody?: string
}) {
  const stream = Readable.from(opts.rawStreamBody ? [Buffer.from(opts.rawStreamBody, 'utf8')] : []) as unknown as NodeIncomingRequest
  stream.method = opts.method
  stream.url = opts.url
  stream.headers = { host: 'example.vercel.app', ...opts.headers }
  if (opts.body !== undefined) {
    stream.body = opts.body
  }

  const headersOut = new Map<string, string>()
  let bodyOut = ''
  const res = {
    statusCode: 200,
    setHeader(k: string, v: string | string[]) {
      headersOut.set(k.toLowerCase(), Array.isArray(v) ? v.join(', ') : v)
    },
    end(chunk?: unknown) {
      if (chunk !== undefined && chunk !== null) {
        bodyOut += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
    },
  } as unknown as ServerResponse

  return {
    req: stream,
    res,
    getResult: () => ({
      status: res.statusCode,
      headers: headersOut,
      body: bodyOut,
      json: () => JSON.parse(bodyOut),
    }),
  }
}

test('isPlaceholderGeminiKey detects AI Studio default placeholder and dummy keys while allowing real keys', () => {
  assert.equal(isPlaceholderGeminiKey('MY_GEMINI_API_KEY'), true)
  assert.equal(isPlaceholderGeminiKey('your-api-key-here'), true)
  assert.equal(isPlaceholderGeminiKey('placeholder'), true)
  assert.equal(isPlaceholderGeminiKey(''), false)
  assert.equal(isPlaceholderGeminiKey('AIzaSyDummyValidLookingKey123456789012345'), false)
})

test('resolveGeminiModel and buildGeminiModelList normalize models and avoid deprecated names', () => {
  assert.equal(resolveGeminiModel(undefined), DEFAULT_GEMINI_MODEL)
  assert.equal(resolveGeminiModel('models/gemini-4-hydrogen'), 'gemini-4-hydrogen')
  assert.equal(resolveGeminiModel('gemini-2.0-flash'), DEFAULT_GEMINI_MODEL)
  assert.equal(resolveGeminiModel('gemini-1.5-pro'), DEFAULT_GEMINI_MODEL)

  const list = buildGeminiModelList(undefined)
  assert.deepEqual(list, [
    'gemini-4-hydrogen',
    'gemini-3.1-flash-lite',
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
  ])
})

test('supportsThinkingLevel only enables thinkingConfig for Gemini 3 and Gemini 4 models', () => {
  assert.equal(supportsThinkingLevel('gemini-4-hydrogen'), true)
  assert.equal(supportsThinkingLevel('gemini-3.1-flash-lite'), true)
  assert.equal(supportsThinkingLevel('models/gemini-4-hydrogen'), true)
  assert.equal(supportsThinkingLevel('gemini-2.5-flash'), false)
  assert.equal(supportsThinkingLevel('gemini-2.5-flash-lite'), false)
})

test('isSafePublicDocumentUrl allows public https URLs and blocks private/loopback/non-http schemes', () => {
  assert.equal(isSafePublicDocumentUrl('https://xyz.supabase.co/storage/v1/object/public/docs/guide.pdf'), true)
  assert.equal(isSafePublicDocumentUrl('http://localhost:3000/secret.pdf'), false)
  assert.equal(isSafePublicDocumentUrl('http://127.0.0.1/secret.pdf'), false)
  assert.equal(isSafePublicDocumentUrl('http://169.254.169.254/latest/meta-data'), false)
  assert.equal(isSafePublicDocumentUrl('http://10.0.0.5/file.pdf'), false)
  assert.equal(isSafePublicDocumentUrl('http://192.168.1.10/file.pdf'), false)
  assert.equal(isSafePublicDocumentUrl('file:///etc/passwd'), false)
})

test('classifyEndpointResponse and formatBackendFailureMessage preserve 502/504 errors instead of masking as unreachable', () => {
  const spaFallback = classifyEndpointResponse(200, 'text/html; charset=utf-8', '<!DOCTYPE html><html></html>')
  assert.equal(spaFallback.kind, 'not_hosted')

  const notFound = classifyEndpointResponse(404, 'text/html', 'Not Found')
  assert.equal(notFound.kind, 'not_hosted')

  const badGateway = classifyEndpointResponse(502, 'text/html', '<html><body>502 Bad Gateway</body></html>')
  assert.equal(badGateway.kind, 'non_json_error')
  assert.equal(badGateway.status, 502)

  const jsonErr = classifyEndpointResponse(
    400,
    'application/json',
    JSON.stringify({ error: 'Gemini key invalid', code: 'bad_key' }),
  )
  assert.equal(jsonErr.kind, 'json_error')
  assert.equal(jsonErr.body.code, 'bad_key')

  const okRes = classifyEndpointResponse(
    200,
    'application/json',
    JSON.stringify({ questions: [{ question: 'Q?', options: ['A', 'B', 'C', 'D'], correct_index: 0, difficulty: 'easy' }], model: 'gemini-4-hydrogen' }),
  )
  assert.equal(okRes.kind, 'ok')

  const msgWith502 = formatBackendFailureMessage([
    { endpoint: '/api/generate-questions', status: 502, reason: badGateway.message },
    { endpoint: '/.netlify/functions/generate-questions', status: 404, reason: 'Endpoint not found (404)' },
  ])
  assert.match(msgWith502, /HTTP 502/)

  const msgBothMissing = formatBackendFailureMessage([
    { endpoint: '/api/generate-questions', status: 404, reason: 'Endpoint not found (404)' },
    { endpoint: '/.netlify/functions/generate-questions', status: 404, reason: 'Endpoint not found (404)' },
  ])
  assert.match(msgBothMissing, /Could not reach any question generator backend/)
})

test('parseQuizJson, validateGeneratedQuestions, and balanceGeneratedAnswers validate and balance cleanly', () => {
  const raw = parseQuizJson(`\`\`\`json
[
  {"question":"Q1?","options":["A1","B1","C1","D1"],"correct_index":0,"difficulty":"easy"},
  {"question":"Q2?","options":["A2","B2","C2","D2"],"correct_index":0,"difficulty":"medium"},
  {"question":"Q3?","options":["A3","B3","C3","D3"],"correct_index":0,"difficulty":"hard"},
  {"question":"Q4?","options":["A4","B4","C4","D4"],"correct_index":0,"difficulty":"easy"}
]
\`\`\``)

  const validated = validateGeneratedQuestions(raw, 4)
  assert.equal(validated.length, 4)

  const balanced = balanceGeneratedAnswers(validated)
  const counts = [0, 0, 0, 0]
  for (const q of balanced) {
    counts[q.correct_index] += 1
    assert.equal(q.options[q.correct_index]?.startsWith('A'), true)
  }
  assert.deepEqual(counts, [1, 1, 1, 1])

  assert.throws(() =>
    validateGeneratedQuestions(
      [{ question: 'Q?', options: ['One', 'Two', 'Three', 'All of the above'], correct_index: 0, difficulty: 'easy' }],
      1,
    ),
  )
})

test('Vercel /api/generate-questions and /api/diagnostics/env handlers return valid JSON via Node adapter', async () => {
  const prevGemini = process.env.GEMINI_API_KEY
  const prevSupabase = process.env.SUPABASE_URL
  const prevAnon = process.env.SUPABASE_ANON_KEY

  try {
    process.env.GEMINI_API_KEY = 'MY_GEMINI_API_KEY'
    process.env.SUPABASE_URL = 'https://example.supabase.co'
    process.env.SUPABASE_ANON_KEY = 'anon-key'

    const healthMock = createMockReqRes({ method: 'GET', url: '/api/generate-questions' })
    await generateQuestionsVercelHandler(healthMock.req, healthMock.res)
    const health = healthMock.getResult()
    assert.equal(health.status, 503)
    assert.equal(health.headers.get('content-type'), 'application/json')
    assert.equal(health.json().geminiConfigured, false)

    const postMock = createMockReqRes({
      method: 'POST',
      url: '/api/generate-questions',
      body: { moduleId: 123, transcript: '' },
    })
    await generateQuestionsVercelHandler(postMock.req, postMock.res)
    const post = postMock.getResult()
    assert.equal(post.status, 500)
    assert.equal(post.headers.get('content-type'), 'application/json')
    assert.equal(post.json().code, 'not_configured')

    const diagMock = createMockReqRes({ method: 'GET', url: '/api/diagnostics/env' })
    await diagnosticsVercelHandler(diagMock.req, diagMock.res)
    const diag = diagMock.getResult()
    assert.equal(diag.status, 200)
    assert.equal(diag.headers.get('content-type'), 'application/json')
    assert.equal(diag.json().gemini.configured, false)
    assert.equal(diag.json().gemini.sources[0].looksLikePlaceholder, true)
  } finally {
    if (prevGemini === undefined) delete process.env.GEMINI_API_KEY
    else process.env.GEMINI_API_KEY = prevGemini
    if (prevSupabase === undefined) delete process.env.SUPABASE_URL
    else process.env.SUPABASE_URL = prevSupabase
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY
    else process.env.SUPABASE_ANON_KEY = prevAnon
  }
})

