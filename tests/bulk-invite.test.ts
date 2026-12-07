import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import adminInviteVercelHandler from '../api/admin-invite-employees'
import { type NodeIncomingRequest } from '../api/_nodeAdapter'
import { parseEmployeeCsv, parseEmployeeCsvDetailed, SAMPLE_EMPLOYEE_CSV } from '../src/lib/csv'
import {
  buildDirectAppInviteLink,
  buildInviteEmailPayload,
  chunkBatchItems,
  DEFAULT_LMS_PUBLIC_URL,
  extractEmailDomain,
  inspectInviteServerConfig,
  isPlaceholderPublicUrl,
  isPlaceholderSecretValue,
  isPlaceholderSenderDomain,
  isResendDomainUnverifiedError,
  isResendTestingModeError,
  isReservedRecipientDomain,
  parseResendBatchResponse,
  resolveConfiguredPublicOrigin,
  resolvePublicAppOriginFromParts,
  rewriteSenderWithVerifiedDomain,
  sanitizeHttpUrl,
  sanitizePublicOrigin,
} from '../src/lib/resendBatch'
import {
  generateInviteLinkForEmployee,
  resolvePublicAppOrigin,
  resolvePublicRedirectUrl,
} from '../netlify/functions/_shared/resend-invite'

function createMockNodeReqRes(opts: { method: string; url: string; body?: unknown; headers?: Record<string, string> }) {
  const req = Readable.from([]) as unknown as NodeIncomingRequest
  req.method = opts.method
  req.url = opts.url
  req.headers = { host: 'example.vercel.app', ...opts.headers }
  if (opts.body !== undefined) req.body = opts.body

  let out = ''
  const res = {
    statusCode: 200,
    setHeader() {},
    end(chunk?: unknown) {
      if (chunk !== undefined && chunk !== null) {
        out += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
      }
    },
  } as unknown as ServerResponse

  return { req, res, json: () => JSON.parse(out), status: () => res.statusCode }
}

test('parseEmployeeCsvDetailed parses standard Name, Email, Department CSV with BOM and quotes', () => {
  const csv = [
    '\uFEFFName,Email,Department',
    '"Doe, Jane",JANE.DOE@COMPANY.COM,Operations',
    'John Smith,john.smith@company.com,Safety',
  ].join('\n')

  const result = parseEmployeeCsvDetailed(csv)
  assert.equal(result.headerError, undefined)
  assert.equal(result.skipped.length, 0)
  assert.deepEqual(result.rows, [
    { full_name: 'Doe, Jane', email: 'jane.doe@company.com', department: 'Operations' },
    { full_name: 'John Smith', email: 'john.smith@company.com', department: 'Safety' },
  ])
})

test('parseEmployeeCsvDetailed skips invalid, reserved-domain, and duplicate emails with clear reasons', () => {
  const csv = [
    'Name,Email,Department,Role',
    'Alice,alice@company.com,Operations,manager',
    'Bob,not-an-email,Safety,employee',
    'Rohan,rohan.naik@example.com,Operations,employee',
    ',missingname@company.com,Safety,employee',
    'Alice Dup,ALICE@COMPANY.COM,Operations,employee',
  ].join('\n')

  const result = parseEmployeeCsvDetailed(csv)
  assert.equal(result.rows.length, 1)
  assert.deepEqual(result.rows[0], {
    full_name: 'Alice',
    email: 'alice@company.com',
    department: 'Operations',
    role: 'manager',
  })
  assert.equal(result.skipped.length, 4)
  assert.match(result.skipped[0]!.reason, /Invalid or missing Email/)
  assert.match(result.skipped[1]!.reason, /Reserved test domain \(example\.com\)/)
  assert.match(result.skipped[2]!.reason, /Missing Name/)
  assert.match(result.skipped[3]!.reason, /Duplicate Email/)
})

test('parseEmployeeCsvDetailed reports missing required headers and sample CSV parses cleanly', () => {
  const bad = parseEmployeeCsvDetailed('Full,Dept\nJane,Ops')
  assert.ok(bad.headerError)
  assert.equal(bad.rows.length, 0)

  const sampleRows = parseEmployeeCsv(SAMPLE_EMPLOYEE_CSV)
  assert.equal(sampleRows.length, 2)
})

test('domain guards detect reserved recipients, placeholder senders, and Resend domain errors', () => {
  assert.equal(extractEmailDomain('Captain LMS <lms@yourcompany.com>'), 'yourcompany.com')
  assert.equal(isPlaceholderSenderDomain('Captain LMS <lms@yourcompany.com>'), 'yourcompany.com')
  assert.equal(isPlaceholderSenderDomain('Captain LMS <lms@captainandcompany.com>'), null)

  assert.equal(isReservedRecipientDomain('rohan@example.com'), 'example.com')
  assert.equal(isReservedRecipientDomain('user@sub.invalid'), 'sub.invalid')
  assert.equal(isReservedRecipientDomain('abdulbaasitshaikh02@gmail.com'), null)

  assert.equal(
    rewriteSenderWithVerifiedDomain('Captain LMS <lms@yourcompany.com>', 'captainandcompany.com'),
    'Captain LMS <lms@captainandcompany.com>',
  )

  assert.equal(
    isResendDomainUnverifiedError('The yourcompany.com domain is not verified. Please, add and verify your domain on https://resend.com/domains'),
    true,
  )
  assert.equal(
    isResendTestingModeError('You can only send testing emails to your own email address (owner@gmail.com).'),
    true,
  )
})

test('buildInviteEmailPayload escapes HTML and sanitizes actionLink URLs', () => {
  const payload = buildInviteEmailPayload({
    from: 'Captain LMS <lms@company.com>',
    organizationName: 'Captain & Co <LMS>',
    to: '  Jane@Company.COM ',
    fullName: '<script>alert(1)</script> Jane',
    department: 'Ops & Safety',
    role: 'employee',
    actionLink: 'https://project.supabase.co/auth/v1/verify?token=abc&type=invite',
  })

  assert.equal(payload.from, 'Captain LMS <lms@company.com>')
  assert.deepEqual(payload.to, ['jane@company.com'])
  assert.ok(!payload.html.includes('<script>'))
  assert.ok(payload.html.includes('&lt;script&gt;'))
  assert.ok(payload.html.includes('https://project.supabase.co/auth/v1/verify?token=abc&amp;type=invite'))
  assert.match(
    payload.html,
    /<img[^>]+src="https:\/\/lmscaptain\.netlify\.app\/assets\/aistudio\/captain-logo_d6af1701\.png"/,
  )
  assert.equal(sanitizeHttpUrl('javascript:alert(1)'), '')
})

test('chunkBatchItems and parseResendBatchResponse handle Resend 100-item batch limits cleanly', () => {
  const items = Array.from({ length: 53 }, (_, i) => i)
  const chunks = chunkBatchItems(items, 25)
  assert.deepEqual(
    chunks.map((c) => c.length),
    [25, 25, 3],
  )
  const manyItems = Array.from({ length: 150 }, (_, i) => i)
  assert.deepEqual(
    chunkBatchItems(manyItems, 200).map((c) => c.length),
    [100, 50],
  )

  const ok = parseResendBatchResponse(JSON.stringify({ data: [{ id: 'id-1' }, { id: 'id-2' }] }), 2)
  assert.deepEqual(ok, { ok: true, ids: ['id-1', 'id-2'] })

  const mismatch = parseResendBatchResponse(JSON.stringify({ data: [{ id: 'id-1' }] }), 2)
  assert.equal(mismatch.ok, false)
})

test('inspectInviteServerConfig identifies exact missing or placeholder invite env vars', () => {
  assert.equal(isPlaceholderSecretValue('your-service-role-key'), true)
  assert.equal(isPlaceholderSecretValue('placeholder'), true)
  assert.equal(isPlaceholderSecretValue('re_live_1234567890'), false)

  const missingKey = inspectInviteServerConfig({
    VITE_SUPABASE_URL: 'https://proj.supabase.co',
    RESEND_API_KEY: 're_live_123',
  })
  assert.equal(missingKey.ok, false)
  assert.deepEqual(missingKey.missingSupabase, ['SUPABASE_SERVICE_ROLE_KEY'])
  assert.match(missingKey.errorMessage || '', /SUPABASE_SERVICE_ROLE_KEY/)

  const configured = inspectInviteServerConfig({
    VITE_SUPABASE_URL: 'https://proj.supabase.co',
    SUPABASE_SERVICE_ROLE_KEY: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid',
    RESEND_API_KEY: 're_live_123',
  })
  assert.equal(configured.ok, true)
  assert.equal(configured.errorMessage, null)
})

test('admin-invite-employees endpoint names missing secrets and accepts optional LMS_FROM_EMAIL', async () => {
  const prevUrl = process.env.SUPABASE_URL
  const prevViteUrl = process.env.VITE_SUPABASE_URL
  const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY
  const prevResend = process.env.RESEND_API_KEY
  const prevFrom = process.env.LMS_FROM_EMAIL
  const prevDigestFrom = process.env.DIGEST_FROM

  try {
    delete process.env.SUPABASE_URL
    process.env.VITE_SUPABASE_URL = 'https://proj.supabase.co'
    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    process.env.RESEND_API_KEY = 're_live_test_key'

    const missingMock = createMockNodeReqRes({
      method: 'POST',
      url: '/api/admin-invite-employees',
      body: { rows: [{ email: 'user@company.com', full_name: 'Test User' }] },
    })
    await adminInviteVercelHandler(missingMock.req, missingMock.res)
    assert.equal(missingMock.status(), 500)
    assert.match(missingMock.json().error, /SUPABASE_SERVICE_ROLE_KEY/)

    process.env.SUPABASE_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.valid'
    delete process.env.LMS_FROM_EMAIL
    delete process.env.DIGEST_FROM

    const noTokenMock = createMockNodeReqRes({
      method: 'POST',
      url: '/api/admin-invite-employees',
      body: { rows: [{ email: 'user@company.com', full_name: 'Test User' }] },
    })
    await adminInviteVercelHandler(noTokenMock.req, noTokenMock.res)
    assert.equal(noTokenMock.status(), 401)
    assert.equal(noTokenMock.json().error, 'Missing auth token')
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL
    else process.env.SUPABASE_URL = prevUrl
    if (prevViteUrl === undefined) delete process.env.VITE_SUPABASE_URL
    else process.env.VITE_SUPABASE_URL = prevViteUrl
    if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole
    if (prevResend === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = prevResend
    if (prevFrom === undefined) delete process.env.LMS_FROM_EMAIL
    else process.env.LMS_FROM_EMAIL = prevFrom
    if (prevDigestFrom === undefined) delete process.env.DIGEST_FROM
    else process.env.DIGEST_FROM = prevDigestFrom
  }
})

test('sanitizePublicOrigin, isPlaceholderPublicUrl, and buildDirectAppInviteLink build safe direct invite URLs', () => {
  assert.equal(isPlaceholderPublicUrl('https://your-site.netlify.app'), true)
  assert.equal(isPlaceholderPublicUrl('https://your-app.vercel.app'), true)
  assert.equal(isPlaceholderPublicUrl('https://example.com/app'), true)
  assert.equal(isPlaceholderPublicUrl('https://lms.captainandcompany.com/admin/employees'), false)

  assert.equal(sanitizePublicOrigin('https://lms.captainandcompany.com/admin/employees?x=1'), 'https://lms.captainandcompany.com')
  assert.equal(sanitizePublicOrigin('http://localhost:3000/app'), 'http://localhost:3000')
  assert.equal(sanitizePublicOrigin('https://user:pass@lms.captainandcompany.com'), '')
  assert.equal(sanitizePublicOrigin('javascript:alert(1)'), '')
  assert.equal(sanitizePublicOrigin('https://your-app.vercel.app'), '')

  assert.equal(
    buildDirectAppInviteLink({
      appOrigin: 'https://lms.captainandcompany.com/',
      hashedToken: 'tok_abc+123=',
      verificationType: 'invite',
      fallbackActionLink: 'https://proj.supabase.co/auth/v1/verify?token=raw',
    }),
    'https://lms.captainandcompany.com/accept-invite?token_hash=tok_abc%2B123%3D&type=invite',
  )

  assert.equal(
    buildDirectAppInviteLink({
      appOrigin: 'https://lms.captainandcompany.com',
      hashedToken: 'tok_xyz',
      verificationType: 'magiclink',
      fallbackActionLink: 'https://proj.supabase.co/auth/v1/verify?token=raw',
    }),
    'https://lms.captainandcompany.com/accept-invite?token_hash=tok_xyz&type=magiclink',
  )

  // Unsupported verification type or missing origin falls back cleanly
  assert.equal(
    buildDirectAppInviteLink({
      appOrigin: 'https://lms.captainandcompany.com',
      hashedToken: 'tok_xyz',
      verificationType: 'unknown_type',
      fallbackActionLink: 'https://proj.supabase.co/auth/v1/verify?token=raw',
    }),
    'https://proj.supabase.co/auth/v1/verify?token=raw',
  )
})

test('resolvePublicAppOrigin ignores placeholder LMS_PUBLIC_URL and falls back to request headers / platform URLs', () => {
  const prevPublicUrl = process.env.LMS_PUBLIC_URL
  const prevVercelProd = process.env.VERCEL_PROJECT_PRODUCTION_URL
  try {
    process.env.LMS_PUBLIC_URL = 'https://your-site.netlify.app'
    delete process.env.VERCEL_PROJECT_PRODUCTION_URL

    const reqWithOrigin = new Request('https://internal.local/api/admin-invite-employees', {
      method: 'POST',
      headers: { origin: 'https://academy.captain.com' },
    })
    assert.equal(resolvePublicAppOrigin(reqWithOrigin), 'https://academy.captain.com')
    assert.equal(resolvePublicRedirectUrl(reqWithOrigin), 'https://academy.captain.com/accept-invite')

    const reqWithForwarded = new Request('http://127.0.0.1/api/admin-invite-employees', {
      method: 'POST',
      headers: {
        'x-forwarded-proto': 'https',
        'x-forwarded-host': 'team-lms.vercel.app',
      },
    })
    assert.equal(resolvePublicAppOrigin(reqWithForwarded), 'https://team-lms.vercel.app')

    process.env.LMS_PUBLIC_URL = 'https://configured.captain.com/'
    assert.equal(resolvePublicAppOrigin(reqWithOrigin), 'https://configured.captain.com')
  } finally {
    if (prevPublicUrl === undefined) delete process.env.LMS_PUBLIC_URL
    else process.env.LMS_PUBLIC_URL = prevPublicUrl
    if (prevVercelProd === undefined) delete process.env.VERCEL_PROJECT_PRODUCTION_URL
    else process.env.VERCEL_PROJECT_PRODUCTION_URL = prevVercelProd
  }
})

test('generateInviteLinkForEmployee builds direct /accept-invite URLs for new and unconfirmed re-invited users', async () => {
  const updateCalls: Array<{ id: string; metadata: unknown }> = []
  const generateCalls: Array<{ type: string; redirectTo?: string }> = []

  const mockAdmin = {
    auth: {
      admin: {
        async generateLink(opts: { type: string; email: string; options?: { redirectTo?: string } }) {
          generateCalls.push({ type: opts.type, redirectTo: opts.options?.redirectTo })
          if (opts.email === 'new@company.com') {
            return {
              data: {
                user: { id: 'user-new-1' },
                properties: {
                  action_link: 'https://proj.supabase.co/auth/v1/verify?token=raw1',
                  hashed_token: 'hash_new_1',
                  verification_type: 'invite',
                },
              },
              error: null,
            }
          }
          if (opts.email === 'pending@company.com') {
            if (opts.type === 'invite') {
              return { data: { user: null, properties: null }, error: { message: 'User already registered' } }
            }
            return {
              data: {
                user: { id: 'user-pending-2', email_confirmed_at: null, last_sign_in_at: null },
                properties: {
                  action_link: 'https://proj.supabase.co/auth/v1/verify?token=raw2',
                  hashed_token: 'hash_pending_2',
                  verification_type: 'magiclink',
                },
              },
              error: null,
            }
          }
          if (opts.type === 'invite') {
            return { data: { user: null, properties: null }, error: { message: 'User already registered' } }
          }
          return {
            data: {
              user: { id: 'user-active-3', email_confirmed_at: '2026-01-01T00:00:00Z', last_sign_in_at: '2026-01-02T00:00:00Z' },
              properties: {
                action_link: 'https://proj.supabase.co/auth/v1/verify?token=raw3',
                hashed_token: 'hash_active_3',
                verification_type: 'magiclink',
              },
            },
            error: null,
          }
        },
        async updateUserById(id: string, attrs: { user_metadata?: unknown }) {
          updateCalls.push({ id, metadata: attrs.user_metadata })
          return { data: {}, error: null }
        },
      },
    },
  } as unknown as Parameters<typeof generateInviteLinkForEmployee>[0]['admin']

  const newRes = await generateInviteLinkForEmployee({
    admin: mockAdmin,
    email: 'new@company.com',
    fullName: 'New Hire',
    department: 'Operations',
    role: 'employee',
    appOrigin: 'https://academy.captain.com',
  })
  assert.equal(newRes.ok, true)
  if (newRes.ok) {
    assert.equal(newRes.actionLink, 'https://academy.captain.com/accept-invite?token_hash=hash_new_1&type=invite')
    assert.equal(newRes.createdNewUser, true)
  }

  const reinviteRes = await generateInviteLinkForEmployee({
    admin: mockAdmin,
    email: 'pending@company.com',
    fullName: 'Pending User',
    department: 'Safety',
    role: 'manager',
    appOrigin: 'https://academy.captain.com',
  })
  assert.equal(reinviteRes.ok, true)
  if (reinviteRes.ok) {
    assert.equal(reinviteRes.actionLink, 'https://academy.captain.com/accept-invite?token_hash=hash_pending_2&type=magiclink')
    assert.equal(reinviteRes.createdNewUser, false)
  }
  assert.deepEqual(updateCalls, [
    { id: 'user-pending-2', metadata: { full_name: 'Pending User', department: 'Safety', role: 'manager' } },
  ])
  assert.equal(generateCalls[0]?.redirectTo, 'https://academy.captain.com/accept-invite')

  const activeRes = await generateInviteLinkForEmployee({
    admin: mockAdmin,
    email: 'active@company.com',
    fullName: 'Active User',
    department: 'Safety',
    role: 'employee',
    appOrigin: 'https://academy.captain.com',
  })
  assert.equal(activeRes.ok, false)
  if (!activeRes.ok) {
    assert.match(activeRes.error, /already registered and active/i)
  }
})

test('resolveConfiguredPublicOrigin and resolvePublicAppOriginFromParts honor changeable env URL and default safely to lmscaptain.netlify.app', () => {
  assert.equal(DEFAULT_LMS_PUBLIC_URL, 'https://lmscaptain.netlify.app')

  // Host-only or trailing-slash LMS_PUBLIC_URL normalizes cleanly
  assert.equal(
    resolveConfiguredPublicOrigin({ LMS_PUBLIC_URL: 'https://lmscaptain.netlify.app/' }),
    'https://lmscaptain.netlify.app',
  )
  assert.equal(
    resolveConfiguredPublicOrigin({ LMS_PUBLIC_URL: 'lmscaptain.netlify.app' }),
    'https://lmscaptain.netlify.app',
  )
  // Easily changeable when env var changes
  assert.equal(
    resolvePublicAppOriginFromParts({
      env: { LMS_PUBLIC_URL: 'https://portal.customcompany.com/' },
      originHeader: 'https://lmscaptain.netlify.app',
    }),
    'https://portal.customcompany.com',
  )
  // Ephemeral local/preview origins fall back to DEFAULT_LMS_PUBLIC_URL when env is unset
  assert.equal(
    resolvePublicAppOriginFromParts({
      env: {},
      originHeader: 'http://localhost:3000',
      requestUrl: 'http://localhost:3000/api/admin-invite-employees',
    }),
    'https://lmscaptain.netlify.app',
  )
  assert.equal(
    resolvePublicAppOriginFromParts({
      env: {},
      originHeader: 'https://ais-dev-abc123.asia-southeast1.run.app',
    }),
    'https://lmscaptain.netlify.app',
  )

  const email = buildInviteEmailPayload({
    from: 'Captain LMS <lms@captainandcompany.com>',
    organizationName: 'Captain LMS',
    to: 'worker@captainandcompany.com',
    fullName: 'Amina Noor',
    department: 'Operations',
    role: 'employee',
    actionLink: 'https://lmscaptain.netlify.app/accept-invite?token_hash=tok_999&type=invite',
    websiteUrl: 'https://lmscaptain.netlify.app',
  })
  assert.ok(email.html.includes('https://lmscaptain.netlify.app/accept-invite?token_hash=tok_999&amp;type=invite'))
  assert.ok(email.html.includes('href="https://lmscaptain.netlify.app/"'))
  assert.ok(email.text.includes('Portal URL: https://lmscaptain.netlify.app/'))
})


