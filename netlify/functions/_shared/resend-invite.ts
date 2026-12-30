import type { SupabaseClient } from '@supabase/supabase-js'
import {
  buildDirectAppInviteLink,
  buildInviteEmailPayload,
  buildLongLivedInviteUrl,
  extractEmailDomain,
  isPlaceholderSecretValue,
  isPlaceholderSenderDomain,
  isResendDomainUnverifiedError,
  isResendTestingModeError,
  isReservedRecipientDomain,
  parseResendBatchResponse,
  resolvePublicAppOriginFromParts,
  rewriteSenderWithVerifiedDomain,
  sanitizePublicOrigin,
  type ResendEmailObject,
} from '../../../src/lib/resendBatch.js'
import {
  createSignedInviteToken,
  formatInviteValidityNote,
  resolveInviteSigningKey,
  resolveInviteTtlDays,
} from './invite-token.js'

export const RESEND_INTER_SEND_DELAY_MS = 550

export function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

export function resolvePublicAppOrigin(req: Request): string {
  return resolvePublicAppOriginFromParts({
    env: process.env,
    originHeader: req.headers.get('origin'),
    forwardedProto: req.headers.get('x-forwarded-proto'),
    forwardedHost: req.headers.get('x-forwarded-host'),
    hostHeader: req.headers.get('host'),
    refererHeader: req.headers.get('referer'),
    requestUrl: req.url,
  })
}

export function resolvePublicRedirectUrl(req: Request): string {
  return `${resolvePublicAppOrigin(req)}/accept-invite`
}

export function getResendInviteConfig(): { apiKey: string; from: string; organizationName: string } | { error: string } {
  const rawApiKey = (process.env.RESEND_API_KEY || '').trim()
  const apiKey = rawApiKey && !isPlaceholderSecretValue(rawApiKey) ? rawApiKey : ''
  const configuredFrom = (process.env.LMS_FROM_EMAIL || process.env.DIGEST_FROM || '').trim()
  const organizationName = (process.env.ORGANIZATION_NAME || 'Captain LMS').trim() || 'Captain LMS'

  if (!apiKey) {
    return {
      error: rawApiKey
        ? 'RESEND_API_KEY appears to be a placeholder. Replace it with your real Resend API key and redeploy.'
        : 'Resend is not configured on the server — missing RESEND_API_KEY.',
    }
  }
  const from = configuredFrom || `${organizationName} <noreply@yourcompany.com>`
  return { apiKey, from, organizationName }
}

async function fetchFirstVerifiedResendDomain(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch('https://api.resend.com/domains', {
      headers: { Authorization: `Bearer ${apiKey}` },
    })
    if (!res.ok) return null
    const json = (await res.json()) as { data?: Array<{ name?: string; status?: string }> }
    return json.data?.find((d) => d.status === 'verified' && d.name)?.name?.trim().toLowerCase() ?? null
  } catch {
    return null
  }
}

export async function resolveResendSender(
  apiKey: string,
  configuredFrom: string,
  forceLookup = false,
): Promise<{ from: string; verifiedDomain: string | null; usingTestingFallback: boolean }> {
  const placeholderDomain = isPlaceholderSenderDomain(configuredFrom)
  if (!placeholderDomain && !forceLookup) {
    return { from: configuredFrom, verifiedDomain: null, usingTestingFallback: false }
  }

  const verifiedDomain = await fetchFirstVerifiedResendDomain(apiKey)
  if (verifiedDomain) {
    return {
      from: rewriteSenderWithVerifiedDomain(configuredFrom, verifiedDomain),
      verifiedDomain,
      usingTestingFallback: false,
    }
  }

  const nameMatch = configuredFrom.match(/^(.+?)\s*<[^>]+>$/)
  const displayName = nameMatch?.[1]?.replace(/^["']|["']$/g, '').trim() || 'Captain LMS'
  return {
    from: `${displayName} <onboarding@resend.dev>`,
    verifiedDomain: null,
    usingTestingFallback: true,
  }
}

function formatFriendlyResendError(status: number, parsedMessage: string, configuredFrom: string): string {
  if (isResendTestingModeError(parsedMessage)) {
    const configuredDomain = extractEmailDomain(configuredFrom)
    return `Resend is in testing mode (no verified domain${configuredDomain ? `; "${configuredDomain}" is not verified` : ''}). Verify your domain at https://resend.com/domains and set LMS_FROM_EMAIL to an address on that domain to send to external recipients.`
  }
  if (isResendDomainUnverifiedError(parsedMessage)) {
    const domain = extractEmailDomain(configuredFrom)
    return `Sender domain "${domain || 'configured domain'}" is not verified in Resend. Verify your domain at https://resend.com/domains and update LMS_FROM_EMAIL.`
  }
  return `Resend HTTP ${status}: ${parsedMessage.slice(0, 220)}`
}

export async function sendSingleResendEmail(
  apiKey: string,
  payload: ResendEmailObject,
  configuredFrom: string,
): Promise<{ ok: true; messageId?: string } | { ok: false; status?: number; rawMessage?: string; error: string }> {
  const maxAttempts = 3
  let lastError = 'Resend request failed.'
  const recipient = payload.to[0]

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      })

      const rawBody = await res.text()
      if (res.ok) {
        let messageId: string | undefined
        try {
          messageId = (JSON.parse(rawBody) as { id?: string }).id
        } catch {
          // Ignore non-JSON body on 2xx
        }
        console.info(`[invite:resend] delivered to=${recipient} attempt=${attempt} messageId=${messageId ?? 'n/a'}`)
        return { ok: true, messageId }
      }

      let parsedMessage = rawBody
      try {
        const jsonErr = JSON.parse(rawBody) as { message?: string }
        if (jsonErr.message) parsedMessage = jsonErr.message
      } catch {
        // Use raw text
      }

      lastError = formatFriendlyResendError(res.status, parsedMessage, configuredFrom)
      const retryable = res.status === 429 || res.status >= 500
      if (retryable && attempt < maxAttempts) {
        const retryAfterSec = Number(res.headers.get('retry-after') || '0')
        await sleep(retryAfterSec > 0 ? retryAfterSec * 1000 : 1000 * attempt)
        continue
      }

      return { ok: false, status: res.status, rawMessage: parsedMessage, error: lastError }
    } catch (err) {
      lastError = `Resend network error: ${err instanceof Error ? err.message : String(err)}`
      if (attempt < maxAttempts) {
        await sleep(800 * attempt)
        continue
      }
      return { ok: false, error: lastError }
    }
  }

  return { ok: false, error: lastError }
}

export async function sendBatchResendEmails(
  apiKey: string,
  payloads: ResendEmailObject[],
  configuredFrom: string,
): Promise<{
  mode: 'batch' | 'single'
  outcomes: Array<{ ok: true; messageId?: string } | { ok: false; error: string }>
}> {
  if (payloads.length === 1) {
    const single = await sendSingleResendEmail(apiKey, payloads[0]!, configuredFrom)
    return { mode: 'single', outcomes: [single.ok ? single : { ok: false, error: single.error }] }
  }

  let activePayloads = payloads
  let triedSenderResolution = false
  const maxAttempts = 3
  let lastBatchError = 'Resend batch request failed.'
  let lastStatus = 0
  let lastRawMessage = ''

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const res = await fetch('https://api.resend.com/emails/batch', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(activePayloads),
      })

      const rawBody = await res.text()
      if (res.ok) {
        const parsed = parseResendBatchResponse(rawBody, activePayloads.length)
        if (parsed.ok) {
          console.info(`[invite:resend-batch] delivered count=${activePayloads.length} attempt=${attempt}`)
          return {
            mode: 'batch',
            outcomes: parsed.ids.map((id) => ({ ok: true as const, messageId: id })),
          }
        }
        lastBatchError = parsed.error
        break
      }

      let parsedMessage = rawBody
      try {
        const jsonErr = JSON.parse(rawBody) as { message?: string }
        if (jsonErr.message) parsedMessage = jsonErr.message
      } catch {
        // Use raw text
      }

      lastStatus = res.status
      lastRawMessage = parsedMessage
      lastBatchError = formatFriendlyResendError(res.status, parsedMessage, configuredFrom)

      if (res.status === 403 && isResendDomainUnverifiedError(parsedMessage) && !triedSenderResolution) {
        triedSenderResolution = true
        const resolved = await resolveResendSender(apiKey, activePayloads[0]!.from, true)
        if (resolved.from !== activePayloads[0]!.from) {
          activePayloads = activePayloads.map((p) => ({ ...p, from: resolved.from }))
          attempt = 0
          continue
        }
      }

      const retryable = res.status === 429 || res.status >= 500
      if (retryable && attempt < maxAttempts) {
        const retryAfterSec = Number(res.headers.get('retry-after') || '0')
        await sleep(retryAfterSec > 0 ? retryAfterSec * 1000 : 1000 * attempt)
        continue
      }
      if (res.status === 401 || (res.status === 403 && !isResendTestingModeError(parsedMessage))) {
        return {
          mode: 'batch',
          outcomes: activePayloads.map(() => ({ ok: false as const, error: lastBatchError })),
        }
      }
      break
    } catch (err) {
      lastBatchError = `Resend batch network error: ${err instanceof Error ? err.message : String(err)}`
      if (attempt < maxAttempts) {
        await sleep(800 * attempt)
        continue
      }
    }
  }

  if (lastStatus === 403 && !isResendTestingModeError(lastRawMessage)) {
    return {
      mode: 'batch',
      outcomes: activePayloads.map(() => ({ ok: false as const, error: lastBatchError })),
    }
  }

  const outcomes: Array<{ ok: true; messageId?: string } | { ok: false; error: string }> = []
  for (let i = 0; i < activePayloads.length; i++) {
    const res = await sendSingleResendEmail(apiKey, activePayloads[i]!, configuredFrom)
    outcomes.push(res.ok ? res : { ok: false, error: res.error })
    if (i < activePayloads.length - 1) await sleep(RESEND_INTER_SEND_DELAY_MS)
  }
  return { mode: 'single', outcomes }
}

export async function generateInviteLinkForEmployee(params: {
  admin: SupabaseClient
  email: string
  fullName: string
  department: string
  role: string
  appOrigin?: string
  redirectTo?: string
}): Promise<{ ok: true; userId: string; actionLink: string; createdNewUser: boolean; expiresNote?: string } | { ok: false; error: string }> {
  const { admin, email, fullName, department, role, appOrigin } = params
  const cleanOrigin = sanitizePublicOrigin(appOrigin)
  const effectiveRedirectTo = params.redirectTo || (cleanOrigin ? `${cleanOrigin}/accept-invite` : undefined)
  const signingKey = resolveInviteSigningKey(process.env)
  const ttlDays = resolveInviteTtlDays(process.env.INVITE_LINK_TTL_DAYS)

  const buildInviteLink = (userId: string, hashedToken?: string, verificationType?: string, fallbackActionLink = '') => {
    if (cleanOrigin && signingKey) {
      const signedToken = createSignedInviteToken({ userId, email, ttlDays, signingKey })
      const longLivedUrl = buildLongLivedInviteUrl(cleanOrigin, signedToken)
      if (longLivedUrl) {
        return { actionLink: longLivedUrl, expiresNote: formatInviteValidityNote(ttlDays) }
      }
    }
    return {
      actionLink: buildDirectAppInviteLink({
        appOrigin: cleanOrigin || undefined,
        hashedToken,
        verificationType,
        fallbackActionLink,
      }),
      expiresNote: undefined,
    }
  }

  const linkOptions = {
    data: { full_name: fullName, department, role },
    ...(effectiveRedirectTo ? { redirectTo: effectiveRedirectTo } : {}),
  }

  const inviteLinkRes = await admin.auth.admin.generateLink({
    type: 'invite',
    email,
    options: linkOptions,
  })

  if (!inviteLinkRes.error && inviteLinkRes.data?.user && inviteLinkRes.data?.properties?.action_link) {
    const built = buildInviteLink(
      inviteLinkRes.data.user.id,
      inviteLinkRes.data.properties.hashed_token,
      inviteLinkRes.data.properties.verification_type || 'invite',
      inviteLinkRes.data.properties.action_link,
    )
    if (!built.actionLink) {
      return { ok: false, error: 'Generated invite link was invalid.' }
    }
    return {
      ok: true,
      userId: inviteLinkRes.data.user.id,
      actionLink: built.actionLink,
      createdNewUser: true,
      expiresNote: built.expiresNote,
    }
  }

  const inviteErrMsg = inviteLinkRes.error?.message || 'Could not generate invite link.'
  const alreadyRegistered = /already.*registered|already exists|duplicate|email_exists/i.test(inviteErrMsg)

  if (!alreadyRegistered) {
    return { ok: false, error: inviteErrMsg }
  }

  const magicLinkRes = await admin.auth.admin.generateLink({
    type: 'magiclink',
    email,
    options: effectiveRedirectTo ? { redirectTo: effectiveRedirectTo } : undefined,
  })

  if (magicLinkRes.error || !magicLinkRes.data?.user || !magicLinkRes.data?.properties?.action_link) {
    return { ok: false, error: inviteErrMsg }
  }

  const existingUser = magicLinkRes.data.user
  if (existingUser.email_confirmed_at || existingUser.last_sign_in_at) {
    return { ok: false, error: 'A user with this email address is already registered and active.' }
  }

  try {
    await admin.auth.admin.updateUserById(existingUser.id, {
      user_metadata: { full_name: fullName, department, role },
    })
  } catch (metaErr) {
    console.warn(`[invite:metadata] failed updating user_metadata for ${existingUser.id}:`, metaErr)
  }

  const built = buildInviteLink(
    existingUser.id,
    magicLinkRes.data.properties.hashed_token,
    magicLinkRes.data.properties.verification_type || 'magiclink',
    magicLinkRes.data.properties.action_link,
  )
  if (!built.actionLink) {
    return { ok: false, error: 'Generated re-invite link was invalid.' }
  }

  return {
    ok: true,
    userId: existingUser.id,
    actionLink: built.actionLink,
    createdNewUser: false,
    expiresNote: built.expiresNote,
  }
}

export async function createAndSendInviteViaResend(params: {
  admin: SupabaseClient
  resendConfig: { apiKey: string; from: string; organizationName: string }
  email: string
  fullName: string
  department: string
  role: string
  appOrigin?: string
  redirectTo?: string
  customMessage?: string
}): Promise<
  { ok: true; userId: string; messageId?: string; actionLink: string; expiresNote?: string } | { ok: false; error: string }
> {
  const { admin, resendConfig, email, fullName, department, role, appOrigin, redirectTo, customMessage } = params

  const reservedDomain = isReservedRecipientDomain(email)
  if (reservedDomain) {
    return {
      ok: false,
      error: `Reserved test domain (${reservedDomain}) cannot receive real emails — replace with a valid email address.`,
    }
  }

  const linkRes = await generateInviteLinkForEmployee({
    admin,
    email,
    fullName,
    department,
    role,
    appOrigin,
    redirectTo,
  })
  if (!linkRes.ok) return linkRes

  const resolvedSender = await resolveResendSender(resendConfig.apiKey, resendConfig.from)
  const cleanWebsite = sanitizePublicOrigin(appOrigin)
  let payload = buildInviteEmailPayload({
    from: resolvedSender.from,
    organizationName: resendConfig.organizationName,
    to: email,
    fullName,
    department,
    role,
    actionLink: linkRes.actionLink,
    websiteUrl: cleanWebsite || undefined,
    expiresNote: linkRes.expiresNote,
    customMessage,
  })

  let sendResult = await sendSingleResendEmail(resendConfig.apiKey, payload, resendConfig.from)
  if (!sendResult.ok && sendResult.status === 403 && isResendDomainUnverifiedError(sendResult.rawMessage || '')) {
    const retrySender = await resolveResendSender(resendConfig.apiKey, resendConfig.from, true)
    if (retrySender.from !== payload.from) {
      payload = { ...payload, from: retrySender.from }
      sendResult = await sendSingleResendEmail(resendConfig.apiKey, payload, resendConfig.from)
    }
  }

  if (!sendResult.ok) {
    if (linkRes.createdNewUser) {
      try {
        await admin.auth.admin.deleteUser(linkRes.userId)
      } catch (cleanupErr) {
        console.warn(`[invite:cleanup] failed to roll back uninvited user=${linkRes.userId}:`, cleanupErr)
      }
    }
    return { ok: false, error: sendResult.error }
  }

  const { error: profileErr } = await admin
    .from('profiles')
    .upsert({ id: linkRes.userId, role, full_name: fullName, department }, { onConflict: 'id' })

  if (profileErr) {
    console.warn(`[invite:profile] profile upsert failed user=${linkRes.userId}: ${profileErr.message}`)
  }

  return {
    ok: true,
    userId: linkRes.userId,
    messageId: sendResult.messageId,
    actionLink: linkRes.actionLink,
    expiresNote: linkRes.expiresNote,
  }
}

export { buildInviteEmailPayload, isReservedRecipientDomain, type ResendEmailObject }
