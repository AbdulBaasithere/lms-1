import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export const DEFAULT_INVITE_LINK_TTL_DAYS = 30
export const MAX_INVITE_LINK_TTL_DAYS = 365
export const INVITE_TOKEN_VERSION = 1

const DERIVED_KEY_DOMAIN_TAG = 'captain-lms-invite-token-v1'
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/
const PLACEHOLDER_SECRET_PATTERN =
  /placeholder|changeme|replace[_-]?me|insert[_-]?key|your[_-]?(?:api|service[_-]?role|resend|invite)[_-]?(?:key|secret)|my[_-]?(?:resend|supabase|invite)[_-]?(?:key|secret)/i

export interface InviteTokenPayload {
  v: number
  uid: string
  email: string
  iat: number
  exp: number | null
  nonce: string
}

export type VerifyInviteTokenResult =
  | { ok: true; payload: InviteTokenPayload }
  | { ok: false; code: 'invalid_token' | 'expired_token' | 'misconfigured'; error: string }

function isPlaceholderValue(raw?: string): boolean {
  const trimmed = (raw ?? '').trim()
  if (!trimmed) return false
  return PLACEHOLDER_SECRET_PATTERN.test(trimmed)
}

export function resolveInviteTtlDays(raw?: string | number | null): number | null {
  if (raw === undefined || raw === null) return DEFAULT_INVITE_LINK_TTL_DAYS
  const text = String(raw).trim().toLowerCase()
  if (!text) return DEFAULT_INVITE_LINK_TTL_DAYS
  if (text === '0' || text === 'never' || text === 'none' || text === 'unlimited' || text === 'infinite') {
    return null
  }
  const parsed = Number(text)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_INVITE_LINK_TTL_DAYS
  }
  return Math.min(MAX_INVITE_LINK_TTL_DAYS, Math.max(1, Math.floor(parsed)))
}

export function formatInviteValidityNote(ttlDays: number | null): string {
  if (ttlDays === null) {
    return 'This invitation link does not expire until you activate your account.'
  }
  if (ttlDays === 1) {
    return 'This invitation link stays valid for 1 day until you activate your account.'
  }
  return `This invitation link stays valid for ${ttlDays} days until you activate your account.`
}

export function isUsingDedicatedInviteSecret(env: Record<string, string | undefined>): boolean {
  const rawSecret = (env.INVITE_TOKEN_SECRET || '').trim()
  return Boolean(rawSecret && !isPlaceholderValue(rawSecret))
}

export function resolveInviteSigningKey(env: Record<string, string | undefined>): string | null {
  const rawSecret = (env.INVITE_TOKEN_SECRET || '').trim()
  if (rawSecret && !isPlaceholderValue(rawSecret)) {
    return rawSecret
  }
  const rawServiceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (rawServiceRoleKey && !isPlaceholderValue(rawServiceRoleKey)) {
    return createHmac('sha256', rawServiceRoleKey)
      .update(DERIVED_KEY_DOMAIN_TAG)
      .digest('hex')
  }
  return null
}

function signEncodedPayload(encodedPayload: string, signingKey: string): Buffer {
  return createHmac('sha256', signingKey).update(encodedPayload).digest()
}

export function createSignedInviteToken(params: {
  userId: string
  email: string
  ttlDays: number | null
  signingKey: string
  nowMs?: number
}): string {
  const uid = params.userId.trim()
  const email = params.email.trim().toLowerCase()
  const signingKey = params.signingKey.trim()

  if (!uid) throw new Error('userId is required to create an invite token.')
  if (!email || !email.includes('@')) throw new Error('Valid email is required to create an invite token.')
  if (!signingKey) throw new Error('signingKey is required to create an invite token.')

  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000)
  const exp =
    params.ttlDays === null
      ? null
      : nowSec + Math.max(1, Math.floor(params.ttlDays)) * 86_400

  const payload: InviteTokenPayload = {
    v: INVITE_TOKEN_VERSION,
    uid,
    email,
    iat: nowSec,
    exp,
    nonce: randomBytes(12).toString('base64url'),
  }

  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url')
  const signature = signEncodedPayload(encodedPayload, signingKey).toString('base64url')
  return `${encodedPayload}.${signature}`
}

export function verifySignedInviteToken(
  token: string,
  signingKey: string,
  nowMs?: number,
): VerifyInviteTokenResult {
  const cleanKey = (signingKey || '').trim()
  if (!cleanKey) {
    return {
      ok: false,
      code: 'misconfigured',
      error: 'Invitation verification secret is not configured on the server.',
    }
  }

  const cleanToken = (token || '').trim()
  if (!cleanToken || cleanToken.length > 2048) {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is invalid or incomplete. Ask your administrator to resend your invite.',
    }
  }

  const dotIdx = cleanToken.indexOf('.')
  if (dotIdx <= 0 || dotIdx !== cleanToken.lastIndexOf('.') || dotIdx === cleanToken.length - 1) {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is invalid or malformed. Ask your administrator to resend your invite.',
    }
  }

  const encodedPayload = cleanToken.slice(0, dotIdx)
  const encodedSig = cleanToken.slice(dotIdx + 1)
  if (!BASE64URL_PATTERN.test(encodedPayload) || !BASE64URL_PATTERN.test(encodedSig)) {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is invalid or malformed. Ask your administrator to resend your invite.',
    }
  }

  const expectedSig = signEncodedPayload(encodedPayload, cleanKey)
  const providedSig = Buffer.from(encodedSig, 'base64url')
  if (expectedSig.length !== providedSig.length || !timingSafeEqual(expectedSig, providedSig)) {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link could not be verified. Ask your administrator to resend your invite.',
    }
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'))
  } catch {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is corrupted. Ask your administrator to resend your invite.',
    }
  }

  if (!parsed || typeof parsed !== 'object') {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is invalid. Ask your administrator to resend your invite.',
    }
  }

  const record = parsed as Record<string, unknown>
  const uid = typeof record.uid === 'string' ? record.uid.trim() : ''
  const email = typeof record.email === 'string' ? record.email.trim().toLowerCase() : ''
  const iat = typeof record.iat === 'number' && Number.isFinite(record.iat) ? record.iat : NaN
  const exp = record.exp === null ? null : typeof record.exp === 'number' && Number.isFinite(record.exp) ? record.exp : NaN
  const nonce = typeof record.nonce === 'string' ? record.nonce : ''

  if (
    record.v !== INVITE_TOKEN_VERSION ||
    !uid ||
    !email ||
    !email.includes('@') ||
    !Number.isFinite(iat) ||
    (exp !== null && !Number.isFinite(exp)) ||
    !nonce
  ) {
    return {
      ok: false,
      code: 'invalid_token',
      error: 'This invitation link is invalid. Ask your administrator to resend your invite.',
    }
  }

  const nowSec = Math.floor((nowMs ?? Date.now()) / 1000)
  if (exp !== null && nowSec > exp) {
    return {
      ok: false,
      code: 'expired_token',
      error: 'This invitation link has expired. Ask your administrator to resend your invite, or sign in below if your account is already active.',
    }
  }

  return {
    ok: true,
    payload: {
      v: INVITE_TOKEN_VERSION,
      uid,
      email,
      iat,
      exp,
      nonce,
    },
  }
}
