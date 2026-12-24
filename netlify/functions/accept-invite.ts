// Netlify Function — verifies long-lived signed invite tokens (?invite=...) and activates accounts safely.
// Token is never consumed on GET/open; only an explicit POST with action='accept' confirms the account.

import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import {
  resolveInviteSigningKey,
  verifySignedInviteToken,
} from './_shared/invite-token.js'
import { inspectInviteServerConfig } from '../../src/lib/resendBatch.js'

const VALID_ROLES = new Set(['employee', 'hr', 'manager', 'admin'])

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
    },
  })
}

export interface AcceptInviteRequestBody {
  action?: 'inspect' | 'accept'
  token?: string
  password?: string
}

export async function processAcceptInvite(params: {
  admin: SupabaseClient
  signingKey: string
  body: AcceptInviteRequestBody
  nowMs?: number
}): Promise<{ status: number; body: Record<string, unknown> }> {
  const { admin, signingKey, body, nowMs } = params
  const action = body.action === 'inspect' ? 'inspect' : 'accept'
  const token = typeof body.token === 'string' ? body.token.trim() : ''

  if (!token) {
    return { status: 400, body: { error: 'Missing invitation token.', code: 'invalid_token' } }
  }

  const verified = verifySignedInviteToken(token, signingKey, nowMs)
  if (!verified.ok) {
    return { status: verified.code === 'misconfigured' ? 500 : 400, body: { error: verified.error, code: verified.code } }
  }

  if (action === 'accept' && body.password !== undefined && body.password !== null && body.password !== '') {
    if (typeof body.password !== 'string' || body.password.length < 6) {
      return { status: 400, body: { error: 'Password must be at least 6 characters.', code: 'invalid_password' } }
    }
    if (body.password.length > 256) {
      return { status: 400, body: { error: 'Password is too long.', code: 'invalid_password' } }
    }
  }

  const { data: userLookup, error: lookupError } = await admin.auth.admin.getUserById(verified.payload.uid)
  if (lookupError || !userLookup?.user) {
    return {
      status: 400,
      body: {
        error: 'This invitation is no longer valid. Please ask your administrator to resend your invite.',
        code: 'invalid_token',
      },
    }
  }

  const user = userLookup.user
  const userEmail = (user.email ?? '').trim().toLowerCase()
  if (!userEmail || userEmail !== verified.payload.email) {
    return {
      status: 400,
      body: {
        error: 'This invitation link no longer matches your account email. Ask your administrator to resend your invite.',
        code: 'invalid_token',
      },
    }
  }

  if (user.email_confirmed_at || user.last_sign_in_at) {
    return {
      status: 409,
      body: {
        error: 'This invitation link has already been used. Sign in below with your email and password.',
        code: 'already_used',
      },
    }
  }

  const { data: profile } = await admin
    .from('profiles')
    .select('full_name, department, role, is_active')
    .eq('id', user.id)
    .maybeSingle()

  if (profile && profile.is_active === false) {
    return {
      status: 403,
      body: {
        error: 'This account has been deactivated. Contact your administrator for assistance.',
        code: 'deactivated',
      },
    }
  }

  const meta = (user.user_metadata ?? {}) as Record<string, unknown>
  const fullName =
    (typeof profile?.full_name === 'string' && profile.full_name.trim()) ||
    (typeof meta.full_name === 'string' && meta.full_name.trim()) ||
    userEmail.split('@')[0] ||
    'Employee'
  const department =
    (typeof profile?.department === 'string' && profile.department.trim()) ||
    (typeof meta.department === 'string' && meta.department.trim()) ||
    'General'
  const rawRole =
    (typeof profile?.role === 'string' && profile.role.trim()) ||
    (typeof meta.role === 'string' && meta.role.trim()) ||
    'employee'
  const role = VALID_ROLES.has(rawRole) ? rawRole : 'employee'
  const expiresAt = verified.payload.exp !== null ? new Date(verified.payload.exp * 1000).toISOString() : null

  if (action === 'inspect') {
    return {
      status: 200,
      body: {
        ok: true,
        email: userEmail,
        fullName,
        department,
        role,
        expiresAt,
      },
    }
  }

  const password = typeof body.password === 'string' && body.password.length >= 6 ? body.password : undefined
  const { error: updateErr } = await admin.auth.admin.updateUserById(user.id, {
    email_confirm: true,
    ...(password ? { password } : {}),
  })
  if (updateErr) {
    return {
      status: 500,
      body: { error: updateErr.message || 'Could not activate your account.', code: 'activation_failed' },
    }
  }

  if (!profile) {
    const { error: profileErr } = await admin
      .from('profiles')
      .upsert({ id: user.id, role, full_name: fullName, department }, { onConflict: 'id' })
    if (profileErr) {
      console.warn(`[accept-invite] profile upsert failed user=${user.id}: ${profileErr.message}`)
    }
  }

  const magicLinkRes = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email: userEmail,
  })
  const hashedToken = magicLinkRes.data?.properties?.hashed_token?.trim()
  const verificationType = (magicLinkRes.data?.properties?.verification_type || 'magiclink').trim().toLowerCase()

  if (magicLinkRes.error || !hashedToken) {
    return {
      status: 500,
      body: {
        ok: false,
        confirmed: true,
        passwordSet: Boolean(password),
        email: userEmail,
        error:
          'Your account was activated, but we could not start your session automatically. Please sign in on the login page.',
        code: 'session_mint_failed',
      },
    }
  }

  return {
    status: 200,
    body: {
      ok: true,
      email: userEmail,
      token_hash: hashedToken,
      verification_type: verificationType,
    },
  }
}

export default async (req: Request) => {
  if (req.method !== 'POST') {
    return new Response('Method not allowed', { status: 405 })
  }

  try {
    const configCheck = inspectInviteServerConfig(process.env)
    const signingKey = resolveInviteSigningKey(process.env)
    if (configCheck.missingSupabase.length > 0 || !signingKey) {
      return json(
        {
          error: 'Invitation verification is not configured on the server yet.',
          code: 'misconfigured',
        },
        500,
      )
    }

    let body: AcceptInviteRequestBody
    try {
      body = (await req.json()) as AcceptInviteRequestBody
    } catch {
      return json({ error: 'Invalid request body.', code: 'bad_request' }, 400)
    }

    const admin = createClient(configCheck.supabaseUrl, configCheck.serviceRoleKey)
    const result = await processAcceptInvite({ admin, signingKey, body })
    return json(result.body, result.status)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: `Could not verify invitation: ${msg.slice(0, 180)}`, code: 'server_error' }, 500)
  }
}
