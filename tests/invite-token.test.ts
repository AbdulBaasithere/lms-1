import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import type { ServerResponse } from 'node:http'
import {
  createSignedInviteToken,
  DEFAULT_INVITE_LINK_TTL_DAYS,
  formatInviteValidityNote,
  isUsingDedicatedInviteSecret,
  resolveInviteSigningKey,
  resolveInviteTtlDays,
  verifySignedInviteToken,
} from '../netlify/functions/_shared/invite-token'
import { buildInviteEmailPayload, buildLongLivedInviteUrl } from '../src/lib/resendBatch'
import { generateInviteLinkForEmployee } from '../netlify/functions/_shared/resend-invite'
import { processAcceptInvite } from '../netlify/functions/accept-invite'
import acceptInviteVercelHandler from '../api/accept-invite'
import type { NodeIncomingRequest } from '../api/_nodeAdapter'

const TEST_SECRET = 'test-invite-secret-key-with-plenty-of-entropy-123456'

function createMockNodeReqRes(opts: { method: string; url: string; body?: unknown; headers?: Record<string, string> }) {
  const req = Readable.from([]) as unknown as NodeIncomingRequest
  req.method = opts.method
  req.url = opts.url
  req.headers = { host: 'lmscaptain.netlify.app', ...opts.headers }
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

  return { req, res, text: () => out, json: () => JSON.parse(out), status: () => res.statusCode }
}

test('resolveInviteTtlDays defaults to 30 days, supports never-expiring mode, and clamps bounds', () => {
  assert.equal(DEFAULT_INVITE_LINK_TTL_DAYS, 30)
  assert.equal(resolveInviteTtlDays(undefined), 30)
  assert.equal(resolveInviteTtlDays(''), 30)
  assert.equal(resolveInviteTtlDays('invalid'), 30)
  assert.equal(resolveInviteTtlDays('-5'), 30)

  assert.equal(resolveInviteTtlDays('0'), null)
  assert.equal(resolveInviteTtlDays('never'), null)
  assert.equal(resolveInviteTtlDays('NONE'), null)
  assert.equal(resolveInviteTtlDays('14'), 14)
  assert.equal(resolveInviteTtlDays('999'), 365)

  assert.match(formatInviteValidityNote(null), /does not expire/i)
  assert.match(formatInviteValidityNote(1), /1 day/i)
  assert.match(formatInviteValidityNote(30), /30 days/i)
})

test('resolveInviteSigningKey prefers INVITE_TOKEN_SECRET and derives deterministically from service role key fallback', () => {
  assert.equal(resolveInviteSigningKey({}), null)
  assert.equal(resolveInviteSigningKey({ INVITE_TOKEN_SECRET: 'placeholder' }), null)

  assert.equal(
    isUsingDedicatedInviteSecret({ INVITE_TOKEN_SECRET: TEST_SECRET }),
    true,
  )
  assert.equal(
    resolveInviteSigningKey({
      INVITE_TOKEN_SECRET: TEST_SECRET,
      SUPABASE_SERVICE_ROLE_KEY: 'service-key-abc',
    }),
    TEST_SECRET,
  )

  const derivedA = resolveInviteSigningKey({ SUPABASE_SERVICE_ROLE_KEY: 'service-key-abc' })
  const derivedB = resolveInviteSigningKey({ SUPABASE_SERVICE_ROLE_KEY: 'service-key-abc' })
  const derivedC = resolveInviteSigningKey({ SUPABASE_SERVICE_ROLE_KEY: 'service-key-xyz' })
  assert.ok(derivedA && derivedA !== 'service-key-abc')
  assert.equal(derivedA, derivedB)
  assert.notEqual(derivedA, derivedC)
  assert.equal(isUsingDedicatedInviteSecret({ SUPABASE_SERVICE_ROLE_KEY: 'service-key-abc' }), false)
})

test('signed invite token remains valid past 1 week, expires after TTL, and rejects tampering', () => {
  const startMs = Date.parse('2026-01-01T00:00:00Z')
  const dayMs = 86_400_000

  const token30 = createSignedInviteToken({
    userId: 'user-123',
    email: 'Employee@Captain.ae',
    ttlDays: 30,
    signingKey: TEST_SECRET,
    nowMs: startMs,
  })

  // Still valid at day 8 (past 1 week!) and day 29
  const day8 = verifySignedInviteToken(token30, TEST_SECRET, startMs + 8 * dayMs)
  assert.equal(day8.ok, true)
  if (day8.ok) {
    assert.equal(day8.payload.uid, 'user-123')
    assert.equal(day8.payload.email, 'employee@captain.ae')
  }
  const day29 = verifySignedInviteToken(token30, TEST_SECRET, startMs + 29 * dayMs)
  assert.equal(day29.ok, true)

  // Expired after 31 days
  const day31 = verifySignedInviteToken(token30, TEST_SECRET, startMs + 31 * dayMs)
  assert.equal(day31.ok, false)
  if (!day31.ok) {
    assert.equal(day31.code, 'expired_token')
  }

  // Non-expiring token stays valid years later
  const tokenNever = createSignedInviteToken({
    userId: 'user-never',
    email: 'forever@captain.ae',
    ttlDays: null,
    signingKey: TEST_SECRET,
    nowMs: startMs,
  })
  const twoYearsLater = verifySignedInviteToken(tokenNever, TEST_SECRET, startMs + 730 * dayMs)
  assert.equal(twoYearsLater.ok, true)
  if (twoYearsLater.ok) {
    assert.equal(twoYearsLater.payload.exp, null)
  }

  // Tampered payload or wrong key rejected
  const [payloadB64, sigB64] = token30.split('.')
  const tamperedPayload = Buffer.from(
    JSON.stringify({ v: 1, uid: 'admin-override', email: 'admin@captain.ae', iat: 1, exp: null, nonce: 'x' }),
    'utf8',
  ).toString('base64url')
  assert.equal(verifySignedInviteToken(`${tamperedPayload}.${sigB64}`, TEST_SECRET, startMs).ok, false)
  assert.equal(verifySignedInviteToken(`${payloadB64}.wrongsig`, TEST_SECRET, startMs).ok, false)
  assert.equal(verifySignedInviteToken(token30, 'different-secret-key', startMs).ok, false)
  assert.equal(verifySignedInviteToken('not-a-valid-token', TEST_SECRET, startMs).ok, false)
})

test('generateInviteLinkForEmployee issues long-lived ?invite= links and email includes validity note', async () => {
  const prevSecret = process.env.INVITE_TOKEN_SECRET
  const prevTtl = process.env.INVITE_LINK_TTL_DAYS
  try {
    process.env.INVITE_TOKEN_SECRET = TEST_SECRET
    process.env.INVITE_LINK_TTL_DAYS = '30'

    const mockAdmin = {
      auth: {
        admin: {
          async generateLink(opts: { type: string; email: string }) {
            if (opts.email === 'active@captain.ae') {
              if (opts.type === 'invite') {
                return { data: { user: null, properties: null }, error: { message: 'User already registered' } }
              }
              return {
                data: {
                  user: { id: 'u-active', email_confirmed_at: '2026-01-01T00:00:00Z', last_sign_in_at: null },
                  properties: { action_link: 'https://proj.supabase.co/auth/v1/verify?token=raw' },
                },
                error: null,
              }
            }
            return {
              data: {
                user: { id: 'u-bulk-1', email_confirmed_at: null, last_sign_in_at: null },
                properties: {
                  action_link: 'https://proj.supabase.co/auth/v1/verify?token=short-otp',
                  hashed_token: 'short-otp-hash',
                  verification_type: 'invite',
                },
              },
              error: null,
            }
          },
          async updateUserById() {
            return { data: {}, error: null }
          },
        },
      },
    } as unknown as Parameters<typeof generateInviteLinkForEmployee>[0]['admin']

    const res = await generateInviteLinkForEmployee({
      admin: mockAdmin,
      email: 'hire@captain.ae',
      fullName: 'New Hire',
      department: 'Operations',
      role: 'employee',
      appOrigin: 'https://lmscaptain.netlify.app',
    })
    assert.equal(res.ok, true)
    if (res.ok) {
      const parsedUrl = new URL(res.actionLink)
      assert.equal(parsedUrl.origin, 'https://lmscaptain.netlify.app')
      assert.equal(parsedUrl.pathname, '/accept-invite')
      const inviteToken = parsedUrl.searchParams.get('invite')
      assert.ok(inviteToken)
      assert.equal(parsedUrl.searchParams.get('token_hash'), null)
      const checked = verifySignedInviteToken(inviteToken!, TEST_SECRET, Date.now() + 14 * 86_400_000)
      assert.equal(checked.ok, true)
      assert.match(res.expiresNote || '', /30 days/i)

      const email = buildInviteEmailPayload({
        from: 'Captain LMS <uae.mis1@captainandcompany.ae>',
        organizationName: 'Captain LMS',
        to: 'hire@captain.ae',
        fullName: 'New Hire',
        department: 'Operations',
        role: 'employee',
        actionLink: res.actionLink,
        websiteUrl: 'https://lmscaptain.netlify.app',
        expiresNote: res.expiresNote,
      })
      assert.ok(email.html.includes('30 days'))
      assert.ok(email.text.includes('30 days'))
    }

    assert.equal(buildLongLivedInviteUrl('javascript:alert(1)', 'abc'), '')
  } finally {
    if (prevSecret === undefined) delete process.env.INVITE_TOKEN_SECRET
    else process.env.INVITE_TOKEN_SECRET = prevSecret
    if (prevTtl === undefined) delete process.env.INVITE_LINK_TTL_DAYS
    else process.env.INVITE_LINK_TTL_DAYS = prevTtl
  }
})

test('processAcceptInvite inspects without consuming, accepts once with password, and blocks replay/deactivated users', async () => {
  const startMs = Date.parse('2026-01-01T00:00:00Z')
  const state = {
    emailConfirmedAt: null as string | null,
    lastSignInAt: null as string | null,
    email: 'staff@captain.ae',
    isActive: true,
    updatedPassword: undefined as string | undefined,
    failMagicLink: false,
  }

  const mockAdmin = {
    auth: {
      admin: {
        async getUserById(id: string) {
          if (id !== 'u-staff-1') return { data: { user: null }, error: { message: 'Not found' } }
          return {
            data: {
              user: {
                id: 'u-staff-1',
                email: state.email,
                email_confirmed_at: state.emailConfirmedAt,
                last_sign_in_at: state.lastSignInAt,
                user_metadata: { full_name: 'Staff Member', department: 'Operations', role: 'employee' },
              },
            },
            error: null,
          }
        },
        async updateUserById(_id: string, attrs: { email_confirm?: boolean; password?: string }) {
          if (attrs.email_confirm) state.emailConfirmedAt = '2026-01-12T10:00:00Z'
          if (attrs.password) state.updatedPassword = attrs.password
          return { data: {}, error: null }
        },
        async generateLink() {
          if (state.failMagicLink) {
            return { data: null, error: { message: 'Rate limited' } }
          }
          return {
            data: {
              properties: {
                hashed_token: 'fresh-session-hash-xyz',
                verification_type: 'magiclink',
              },
            },
            error: null,
          }
        },
      },
    },
    from() {
      return {
        select() {
          return this
        },
        eq() {
          return this
        },
        async maybeSingle() {
          return {
            data: {
              full_name: 'Staff Member',
              department: 'Operations',
              role: 'employee',
              is_active: state.isActive,
            },
            error: null,
          }
        },
        async upsert() {
          return { error: null }
        },
      }
    },
  } as unknown as Parameters<typeof processAcceptInvite>[0]['admin']

  const token = createSignedInviteToken({
    userId: 'u-staff-1',
    email: 'staff@captain.ae',
    ttlDays: 30,
    signingKey: TEST_SECRET,
    nowMs: startMs,
  })

  // 1. Inspect on day 12 does NOT consume the invite
  const inspectRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'inspect', token },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(inspectRes.status, 200)
  assert.equal(inspectRes.body.ok, true)
  assert.equal(inspectRes.body.email, 'staff@captain.ae')
  assert.equal(state.emailConfirmedAt, null)

  // 2. Short password rejected BEFORE consuming the token
  const badPwRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'accept', token, password: '123' },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(badPwRes.status, 400)
  assert.equal(badPwRes.body.code, 'invalid_password')
  assert.equal(state.emailConfirmedAt, null)

  // 3. Deactivated account blocked
  state.isActive = false
  const deactivatedRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'accept', token, password: 'strongpassword' },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(deactivatedRes.status, 403)
  assert.equal(deactivatedRes.body.code, 'deactivated')
  state.isActive = true

  // 4. Explicit accept activates account, saves password, and mints fresh OTP
  const acceptRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'accept', token, password: 'strongpassword' },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(acceptRes.status, 200)
  assert.equal(acceptRes.body.ok, true)
  assert.equal(acceptRes.body.token_hash, 'fresh-session-hash-xyz')
  assert.equal(acceptRes.body.verification_type, 'magiclink')
  assert.equal(state.updatedPassword, 'strongpassword')
  assert.ok(state.emailConfirmedAt)

  // 5. Replay rejected as already_used
  const replayRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'accept', token },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(replayRes.status, 409)
  assert.equal(replayRes.body.code, 'already_used')

  // 6. Email mismatch rejected
  state.emailConfirmedAt = null
  state.email = 'different@captain.ae'
  const mismatchRes = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'inspect', token },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(mismatchRes.status, 400)
  assert.equal(mismatchRes.body.code, 'invalid_token')

  // 7. Partial failure after confirm returns confirmed: true
  state.email = 'staff@captain.ae'
  state.failMagicLink = true
  const partialFail = await processAcceptInvite({
    admin: mockAdmin,
    signingKey: TEST_SECRET,
    body: { action: 'accept', token, password: 'strongpassword' },
    nowMs: startMs + 12 * 86_400_000,
  })
  assert.equal(partialFail.status, 500)
  assert.equal(partialFail.body.confirmed, true)
})

test('Vercel accept-invite wrapper enforces POST and reports missing config cleanly', async () => {
  const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY
  const prevSecret = process.env.INVITE_TOKEN_SECRET
  try {
    const getMock = createMockNodeReqRes({ method: 'GET', url: '/api/accept-invite' })
    await acceptInviteVercelHandler(getMock.req, getMock.res)
    assert.equal(getMock.status(), 405)

    delete process.env.SUPABASE_SERVICE_ROLE_KEY
    delete process.env.INVITE_TOKEN_SECRET
    const postMock = createMockNodeReqRes({
      method: 'POST',
      url: '/api/accept-invite',
      body: { action: 'inspect', token: 'abc.def' },
    })
    await acceptInviteVercelHandler(postMock.req, postMock.res)
    assert.equal(postMock.status(), 500)
    assert.equal(postMock.json().code, 'misconfigured')
  } finally {
    if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole
    if (prevSecret === undefined) delete process.env.INVITE_TOKEN_SECRET
    else process.env.INVITE_TOKEN_SECRET = prevSecret
  }
})
