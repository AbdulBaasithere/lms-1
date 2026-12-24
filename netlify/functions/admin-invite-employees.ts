// Netlify Function — bulk-invites employees from the CSV import UI (src/views/admin/EmployeesView.vue).
// Runs server-side so it can use the Supabase service role key, which must never reach the browser.

import { createClient } from '@supabase/supabase-js'
import {
  buildInviteEmailPayload,
  generateInviteLinkForEmployee,
  getResendInviteConfig,
  isReservedRecipientDomain,
  resolvePublicAppOrigin,
  resolveResendSender,
  sendBatchResendEmails,
  type ResendEmailObject,
} from './_shared/resend-invite.js'
import { inspectInviteServerConfig } from '../../src/lib/resendBatch.js'

interface InviteRow {
  full_name?: string
  email?: string
  department?: string
  role?: string
}

const VALID_ROLES = new Set(['employee', 'hr', 'manager', 'admin'])

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

export default async (req: Request) => {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 })

  try {
    const configCheck = inspectInviteServerConfig(process.env)
    if (configCheck.missingSupabase.length > 0) {
      return json({ error: configCheck.errorMessage, missing: configCheck.missingSupabase }, 500)
    }

    const resendConfig = getResendInviteConfig()
    if ('error' in resendConfig) {
      return json({ error: resendConfig.error, missing: configCheck.missingResend }, 500)
    }

    const authHeader = req.headers.get('authorization') ?? ''
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Missing auth token' }, 401)

    const admin = createClient(configCheck.supabaseUrl, configCheck.serviceRoleKey)

    const { data: userData, error: userError } = await admin.auth.getUser(token)
    if (userError || !userData.user) {
      return json({ error: 'Invalid session' }, 401)
    }

    const { data: callerProfile } = await admin
      .from('profiles')
      .select('role')
      .eq('id', userData.user.id)
      .maybeSingle()
    if (callerProfile?.role !== 'admin') {
      return json({ error: 'Admins only' }, 403)
    }

  let rows: InviteRow[]
  try {
    const body = (await req.json()) as { rows?: InviteRow[] }
    rows = body.rows ?? []
  } catch {
    return json({ error: 'Invalid request body' }, 400)
  }
  if (!rows.length) return json({ error: 'No rows to invite' }, 400)
  if (rows.length > 100) return json({ error: 'Max 100 rows per import' }, 400)

  const appOrigin = resolvePublicAppOrigin(req)
  const redirectTo = appOrigin ? `${appOrigin}/accept-invite` : undefined
  const resolvedSender = await resolveResendSender(resendConfig.apiKey, resendConfig.from)
  const results: { email: string; success: boolean; provider?: string; messageId?: string; error?: string }[] =
    Array.from({ length: rows.length })

  interface PreparedInvite {
    rowIndex: number
    email: string
    fullName: string
    department: string
    role: string
    userId: string
    createdNewUser: boolean
    payload: ResendEmailObject
  }

  const prepared: PreparedInvite[] = []
  const seenEmails = new Set<string>()

  for (let idx = 0; idx < rows.length; idx++) {
    const row = rows[idx]!
    const email = (row.email ?? '').trim().toLowerCase()
    const fullName = (row.full_name ?? '').trim()
    const department = (row.department ?? '').trim() || 'General'
    const role = row.role && VALID_ROLES.has(row.role) ? row.role : 'employee'

    if (!email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
      results[idx] = { email: row.email ?? '(missing email)', success: false, error: 'Invalid email address.' }
      continue
    }
    const reservedDomain = isReservedRecipientDomain(email)
    if (reservedDomain) {
      results[idx] = {
        email,
        success: false,
        error: `Reserved test domain (${reservedDomain}) cannot receive real emails — replace with a valid email address.`,
      }
      continue
    }
    if (!fullName) {
      results[idx] = { email, success: false, error: 'Full name is required.' }
      continue
    }
    if (seenEmails.has(email)) {
      results[idx] = { email, success: false, error: 'Duplicate email in batch.' }
      continue
    }
    seenEmails.add(email)

    const linkRes = await generateInviteLinkForEmployee({
      admin,
      email,
      fullName,
      department,
      role,
      appOrigin,
      redirectTo,
    })

    if (!linkRes.ok) {
      results[idx] = { email, success: false, provider: 'resend', error: linkRes.error }
      continue
    }

    prepared.push({
      rowIndex: idx,
      email,
      fullName,
      department,
      role,
      userId: linkRes.userId,
      createdNewUser: linkRes.createdNewUser,
      payload: buildInviteEmailPayload({
        from: resolvedSender.from,
        organizationName: resendConfig.organizationName,
        to: email,
        fullName,
        department,
        role,
        actionLink: linkRes.actionLink,
        websiteUrl: appOrigin,
        expiresNote: linkRes.expiresNote,
      }),
    })
  }

  let deliveryMode: 'batch' | 'single' = 'batch'
  if (prepared.length > 0) {
    const dispatched = await sendBatchResendEmails(
      resendConfig.apiKey,
      prepared.map((p) => p.payload),
      resendConfig.from,
    )
    deliveryMode = dispatched.mode

    for (let i = 0; i < prepared.length; i++) {
      const item = prepared[i]!
      const outcome = dispatched.outcomes[i]!
      if (outcome.ok) {
        const { error: profileErr } = await admin
          .from('profiles')
          .upsert({ id: item.userId, role: item.role, full_name: item.fullName, department: item.department }, { onConflict: 'id' })
        if (profileErr) {
          console.warn(`[invite:profile] profile upsert failed user=${item.userId}: ${profileErr.message}`)
        }
        results[item.rowIndex] = {
          email: item.email,
          success: true,
          provider: 'resend',
          messageId: outcome.messageId,
        }
      } else {
        if (item.createdNewUser) {
          try {
            await admin.auth.admin.deleteUser(item.userId)
          } catch (cleanupErr) {
            console.warn(`[invite:cleanup] failed to roll back uninvited user=${item.userId}:`, cleanupErr)
          }
        }
        results[item.rowIndex] = {
          email: item.email,
          success: false,
          provider: 'resend',
          error: outcome.error,
        }
      }
    }
  }

    return json({ results, provider: 'resend', mode: deliveryMode }, 200)
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return json({ error: `Invite service failed unexpectedly: ${msg.slice(0, 180)}`, code: 'server_error' }, 500)
  }
}
