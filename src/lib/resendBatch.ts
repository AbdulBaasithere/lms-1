export interface ResendEmailObject {
  from: string
  to: [string]
  subject: string
  html: string
  text: string
}

export interface InviteEmailParams {
  from: string
  organizationName: string
  to: string
  fullName: string
  department: string
  role: string
  actionLink: string
  websiteUrl?: string
  logoUrl?: string
  expiresNote?: string
  customMessage?: string
}

export const MAX_INVITE_MESSAGE_LENGTH = 600

export const RESEND_MAX_BATCH_SIZE = 100
export const DEFAULT_LMS_PUBLIC_URL = 'https://lmscaptain.netlify.app'
export const COMPANY_LOGO_PATH = '/assets/aistudio/captain-logo_d6af1701.png'
export const DEFAULT_COMPANY_LOGO_URL = `${DEFAULT_LMS_PUBLIC_URL}${COMPANY_LOGO_PATH}`

const RESERVED_RECIPIENT_DOMAINS = new Set([
  'example.com',
  'example.org',
  'example.net',
  'example.edu',
  'test.com',
])

const RESERVED_RECIPIENT_SUFFIXES = ['.example', '.invalid', '.local', '.localhost', '.test']

const PLACEHOLDER_SENDER_DOMAINS = new Set([
  'yourcompany.com',
  'example.com',
  'example.org',
  'example.net',
  'yourdomain.com',
  'company.com',
])

export function extractEmailAddress(raw: string): string {
  const trimmed = raw.trim()
  const bracketMatch = trimmed.match(/<([^<>@\s]+@[^<>@\s]+\.[^<>@\s]+)>/)
  if (bracketMatch?.[1]) return bracketMatch[1].trim().toLowerCase()
  return trimmed.toLowerCase()
}

export function extractEmailDomain(raw: string): string {
  const email = extractEmailAddress(raw)
  const atIdx = email.lastIndexOf('@')
  if (atIdx === -1) return ''
  return email.slice(atIdx + 1).trim().toLowerCase()
}

export function isReservedRecipientDomain(emailOrFrom: string): string | null {
  const domain = extractEmailDomain(emailOrFrom)
  if (!domain) return null
  if (RESERVED_RECIPIENT_DOMAINS.has(domain)) return domain
  for (const suffix of RESERVED_RECIPIENT_SUFFIXES) {
    if (domain.endsWith(suffix) || domain === suffix.slice(1)) {
      return domain
    }
  }
  return null
}

export function isPlaceholderSenderDomain(fromHeader: string): string | null {
  const domain = extractEmailDomain(fromHeader)
  if (!domain) return null
  if (PLACEHOLDER_SENDER_DOMAINS.has(domain)) return domain
  return isReservedRecipientDomain(domain)
}

export function rewriteSenderWithVerifiedDomain(fromHeader: string, verifiedDomain: string, localPart = 'noreply'): string {
  const trimmed = fromHeader.trim()
  const cleanDomain = verifiedDomain.trim().toLowerCase()
  const nameMatch = trimmed.match(/^(.+?)\s*<[^>]+>$/)
  const displayName = nameMatch?.[1]?.replace(/^["']|["']$/g, '').trim() || 'Captain LMS'
  const currentEmail = extractEmailAddress(trimmed)
  const currentLocal = currentEmail.includes('@') ? currentEmail.split('@')[0] : ''
  const chosenLocal = currentLocal && /^[a-z0-9._+-]+$/i.test(currentLocal) ? currentLocal : localPart
  return `${displayName} <${chosenLocal}@${cleanDomain}>`
}

export function isResendDomainUnverifiedError(message: string): boolean {
  return /domain is not verified|verify your domain|resend\.com\/domains/i.test(message)
}

export function isResendTestingModeError(message: string): boolean {
  return /only send testing emails to your own email address/i.test(message)
}

export function escapeHtmlForEmail(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

const PLACEHOLDER_PUBLIC_HOSTS = new Set([
  'your-site.netlify.app',
  'your-app.vercel.app',
  'yourcompany.com',
  'yourdomain.com',
  'company.com',
])

export const VALID_INVITE_VERIFICATION_TYPES = new Set([
  'invite',
  'magiclink',
  'signup',
  'recovery',
  'email',
] as const)

export type InviteVerificationType = 'invite' | 'magiclink' | 'signup' | 'recovery' | 'email'

const PLACEHOLDER_URL_SUFFIXES = ['.example', '.invalid', '.test']

export function isPlaceholderPublicUrl(rawUrl?: string): boolean {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed) return false
  if (isPlaceholderSecretValue(trimmed)) return true
  try {
    const parsed = new URL(trimmed)
    const host = parsed.hostname.toLowerCase()
    if (!host) return true
    if (PLACEHOLDER_PUBLIC_HOSTS.has(host)) return true
    if (host.startsWith('placeholder.')) return true
    if (RESERVED_RECIPIENT_DOMAINS.has(host)) return true
    for (const suffix of PLACEHOLDER_URL_SUFFIXES) {
      if (host.endsWith(suffix) || host === suffix.slice(1)) return true
    }
    return false
  } catch {
    return true
  }
}

export function sanitizePublicOrigin(rawUrl?: string): string {
  const trimmed = (rawUrl ?? '').trim()
  if (!trimmed || /[\r\n\t\s]/.test(trimmed)) return ''
  try {
    const parsed = new URL(trimmed)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return ''
    if (parsed.username || parsed.password) return ''
    if (!parsed.hostname || isPlaceholderPublicUrl(parsed.origin)) return ''
    return parsed.origin
  } catch {
    return ''
  }
}

export function isEphemeralPreviewOrigin(origin: string): boolean {
  try {
    const host = new URL(origin).hostname.toLowerCase()
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '[::1]' ||
      host.endsWith('.local') ||
      host.endsWith('.run.app')
    )
  } catch {
    return true
  }
}

export function resolveConfiguredPublicOrigin(env: Record<string, string | undefined>): string | undefined {
  const candidates = [env.LMS_PUBLIC_URL, env.VITE_LMS_PUBLIC_URL, env.PUBLIC_SITE_URL]
  for (const raw of candidates) {
    const trimmed = (raw ?? '').trim()
    if (!trimmed || /[\r\n\t\s]/.test(trimmed)) continue
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const clean = sanitizePublicOrigin(withScheme)
    if (clean) return clean
  }
  return undefined
}

export function resolvePublicAppOriginFromParts(params: {
  env: Record<string, string | undefined>
  originHeader?: string | null
  forwardedProto?: string | null
  forwardedHost?: string | null
  hostHeader?: string | null
  refererHeader?: string | null
  requestUrl?: string | null
}): string {
  const configured = resolveConfiguredPublicOrigin(params.env)
  if (configured) return configured

  const candidates: string[] = []

  const originCandidate = sanitizePublicOrigin(params.originHeader || '')
  if (originCandidate) candidates.push(originCandidate)

  const protoHeader = (params.forwardedProto || '').split(',')[0]?.trim().toLowerCase()
  const host = (params.forwardedHost || params.hostHeader || '').split(',')[0]?.trim()
  if (host && !host.includes('@') && !/[\s\\]/.test(host)) {
    const proto = protoHeader === 'http' || protoHeader === 'https' ? protoHeader : 'https'
    const clean = sanitizePublicOrigin(`${proto}://${host}`)
    if (clean) candidates.push(clean)
  }

  const refererCandidate = sanitizePublicOrigin(params.refererHeader || '')
  if (refererCandidate) candidates.push(refererCandidate)

  const platformCandidates = [
    params.env.URL,
    params.env.DEPLOY_PRIME_URL,
    params.env.VERCEL_PROJECT_PRODUCTION_URL,
    params.env.VERCEL_URL,
  ]
  for (const rawCandidate of platformCandidates) {
    const trimmed = (rawCandidate ?? '').trim()
    if (!trimmed) continue
    const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
    const clean = sanitizePublicOrigin(withScheme)
    if (clean) candidates.push(clean)
  }

  const reqCandidate = sanitizePublicOrigin(params.requestUrl || '')
  if (reqCandidate) candidates.push(reqCandidate)

  for (const candidate of candidates) {
    if (!isEphemeralPreviewOrigin(candidate)) {
      return candidate
    }
  }

  return DEFAULT_LMS_PUBLIC_URL
}

export function sanitizeHttpUrl(raw: string): string {
  try {
    const parsed = new URL(raw.trim())
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString()
    }
  } catch {
    // Fall through
  }
  return ''
}

export function buildDirectAppInviteLink(params: {
  appOrigin?: string
  hashedToken?: string
  verificationType?: string
  fallbackActionLink: string
}): string {
  const cleanOrigin = sanitizePublicOrigin(params.appOrigin)
  const cleanToken = (params.hashedToken ?? '').trim()
  const rawType = (params.verificationType ?? 'invite').trim().toLowerCase() as InviteVerificationType

  if (cleanOrigin && cleanToken && VALID_INVITE_VERIFICATION_TYPES.has(rawType)) {
    return `${cleanOrigin}/accept-invite?token_hash=${encodeURIComponent(cleanToken)}&type=${encodeURIComponent(rawType)}`
  }

  return sanitizeHttpUrl(params.fallbackActionLink)
}

export function buildLongLivedInviteUrl(appOrigin: string | undefined, inviteToken: string): string {
  const cleanOrigin = sanitizePublicOrigin(appOrigin)
  const cleanToken = (inviteToken ?? '').trim()
  if (!cleanOrigin || !cleanToken) return ''
  return `${cleanOrigin}/accept-invite?invite=${encodeURIComponent(cleanToken)}`
}

export function normalizeInviteCustomMessage(raw?: string): string {
  if (!raw) return ''
  const cleaned = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!cleaned) return ''
  return cleaned.slice(0, MAX_INVITE_MESSAGE_LENGTH).trim()
}

export function formatRoleDisplayLabel(role?: string): string {
  const key = (role ?? 'employee').trim().toLowerCase()
  if (key === 'hr') return 'HR'
  if (key === 'admin') return 'Administrator'
  if (key === 'manager') return 'Manager'
  return 'Employee'
}

export function buildInviteMailtoHref(params: {
  to: string
  fullName: string
  organizationName: string
  department?: string
  role?: string
  actionLink: string
  customMessage?: string
  expiresNote?: string
}): string {
  const firstName = params.fullName.trim().split(/\s+/)[0] || params.fullName.trim() || 'there'
  const note = normalizeInviteCustomMessage(params.customMessage)
  const subject = `You're invited to ${params.organizationName}`
  const bodyLines = [
    `Hi ${firstName},`,
    '',
    `You have been invited to join ${params.organizationName}.`,
    `Department: ${params.department?.trim() || 'General'}`,
    `Role: ${formatRoleDisplayLabel(params.role)}`,
    ...(note ? ['', note] : []),
    '',
    'Use the link below to activate your account and set your password:',
    params.actionLink,
    ...(params.expiresNote?.trim() ? ['', params.expiresNote.trim()] : []),
    '',
    'Best regards,',
    `${params.organizationName} Team`,
  ]
  return `mailto:${encodeURIComponent(params.to.trim())}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(bodyLines.join('\n'))}`
}

export function buildInviteEmailPayload(params: InviteEmailParams): ResendEmailObject {
  const firstName = params.fullName.trim().split(/\s+/)[0] || params.fullName.trim() || 'there'
  const cleanEmail = params.to.trim().toLowerCase()
  const safeOrg = escapeHtmlForEmail(params.organizationName)
  const safeName = escapeHtmlForEmail(firstName)
  const safeEmail = escapeHtmlForEmail(cleanEmail)
  const safeDept = escapeHtmlForEmail(params.department || 'General')
  const roleLabel = formatRoleDisplayLabel(params.role)
  const safeRole = escapeHtmlForEmail(roleLabel)
  const safeActionUrl = sanitizeHttpUrl(params.actionLink)
  const safeLinkHtml = escapeHtmlForEmail(safeActionUrl)
  const cleanWebsite = sanitizePublicOrigin(params.websiteUrl)
  const explicitLogo = sanitizeHttpUrl(params.logoUrl || '')
  const resolvedLogoUrl =
    explicitLogo && !isEphemeralPreviewOrigin(explicitLogo)
      ? explicitLogo
      : cleanWebsite && !isEphemeralPreviewOrigin(cleanWebsite)
        ? `${cleanWebsite}${COMPANY_LOGO_PATH}`
        : DEFAULT_COMPANY_LOGO_URL
  const safeLogoUrl = escapeHtmlForEmail(resolvedLogoUrl)

  const cleanMessage = normalizeInviteCustomMessage(params.customMessage)
  const customMessageHtml = cleanMessage
    ? `
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin: 0 0 22px; background: #fff7f7; border-left: 3px solid #dd3333; border-radius: 0 8px 8px 0;">
          <tr>
            <td style="padding: 13px 16px;">
              <p style="margin: 0 0 4px; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; color: #b91c1c;">Message from your administrator</p>
              <p style="margin: 0; font-size: 14px; line-height: 1.55; color: #1f2937;">${escapeHtmlForEmail(cleanMessage).replace(/\n/g, '<br />')}</p>
            </td>
          </tr>
        </table>
      `.trim()
    : ''

  const cleanExpiresNote = (params.expiresNote ?? '').trim()
  const expiresNoteHtml = cleanExpiresNote
    ? `<p style="margin: 12px 0 0; font-size: 12.5px; color: #475569;">${escapeHtmlForEmail(cleanExpiresNote)}</p>`
    : ''

  const websiteLineHtml = cleanWebsite
    ? `<p style="margin: 8px 0 0; font-size: 12px; color: #64748b;">Portal: <a href="${escapeHtmlForEmail(`${cleanWebsite}/`)}" style="color: #dd3333; text-decoration: none; font-weight: 600;">${escapeHtmlForEmail(`${cleanWebsite}/`)}</a></p>`
    : ''

  const subject = `You're invited to ${params.organizationName}`
  const html = `
    <div style="margin: 0; padding: 28px 16px; background-color: #f3f5f9; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #172033; line-height: 1.55;">
      <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width: 580px; margin: 0 auto; background: #ffffff; border-radius: 14px; overflow: hidden; border: 1px solid #e2e8f0;">
        <tr>
          <td style="height: 4px; background-color: #dd3333; font-size: 0; line-height: 0;">&nbsp;</td>
        </tr>
        <tr>
          <td style="background-color: #11131a; padding: 18px 26px;">
            <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%">
              <tr>
                <td style="vertical-align: middle;">
                  <table role="presentation" cellspacing="0" cellpadding="0" border="0">
                    <tr>
                      <td style="background-color: #ffffff; border-radius: 8px; padding: 5px 9px; vertical-align: middle;">
                        <img src="${safeLogoUrl}" alt="${safeOrg} Logo" height="28" style="display: block; height: 28px; width: auto; border: 0; outline: none; text-decoration: none;" />
                      </td>
                      <td style="padding-left: 12px; vertical-align: middle;">
                        <strong style="display: block; font-size: 16px; letter-spacing: 0.2px; color: #ffffff;">${safeOrg}</strong>
                        <span style="display: block; font-size: 10.5px; letter-spacing: 0.1em; text-transform: uppercase; color: #cbd5e1; margin-top: 1px;">Onboarding Invitation</span>
                      </td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding: 28px 26px 24px;">
            <h1 style="margin: 0 0 10px; font-size: 22px; line-height: 1.3; font-weight: 700; color: #0f172a;">Welcome aboard, ${safeName}</h1>
            <p style="margin: 0 0 20px; font-size: 15px; color: #334155;">
              You have been invited to join <strong>${safeOrg}</strong>. Use the secure button below to activate your account and set your password.
            </p>

            ${customMessageHtml}

            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="margin: 0 0 24px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 10px;">
              <tr>
                <td style="padding: 14px 18px;">
                  <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="font-size: 13.5px; color: #334155;">
                    <tr>
                      <td style="padding: 4px 0; width: 118px; color: #64748b; font-weight: 600;">Work Email</td>
                      <td style="padding: 4px 0; color: #0f172a; font-weight: 600;">${safeEmail}</td>
                    </tr>
                    <tr>
                      <td style="padding: 4px 0; color: #64748b; font-weight: 600;">Department</td>
                      <td style="padding: 4px 0; color: #0f172a;">${safeDept}</td>
                    </tr>
                    <tr>
                      <td style="padding: 4px 0; color: #64748b; font-weight: 600;">Role</td>
                      <td style="padding: 4px 0; color: #0f172a;">${safeRole}</td>
                    </tr>
                  </table>
                </td>
              </tr>
            </table>

            <p style="margin: 0 0 24px;">
              <a href="${safeLinkHtml}" style="display: inline-block; background-color: #dd3333; color: #ffffff; text-decoration: none; font-size: 14.5px; font-weight: 700; padding: 13px 24px; border-radius: 8px; letter-spacing: 0.01em;">
                Accept Invitation &amp; Set Password
              </a>
            </p>

            <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="border-top: 1px solid #e2e8f0; padding-top: 16px;">
              <tr>
                <td style="padding-top: 16px;">
                  <p style="margin: 0 0 6px; font-size: 12px; color: #64748b;">
                    If the button does not work, copy and paste this link into your browser:
                  </p>
                  <p style="margin: 0; padding: 9px 11px; background-color: #f8fafc; border: 1px solid #e2e8f0; border-radius: 6px; font-size: 11.5px; word-break: break-all; color: #334155;">${safeLinkHtml}</p>
                  ${expiresNoteHtml}
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color: #f8fafc; border-top: 1px solid #e2e8f0; padding: 16px 26px;">
            <p style="margin: 0; font-size: 12px; color: #64748b;">
              Sent securely by ${safeOrg}. If you were not expecting this invitation, you can safely ignore this email.
            </p>
            ${websiteLineHtml}
          </td>
        </tr>
      </table>
    </div>
  `.trim()

  const text = [
    `Welcome aboard, ${firstName}!`,
    '',
    `You have been invited to join ${params.organizationName}.`,
    `Work Email: ${cleanEmail}`,
    `Department: ${params.department || 'General'}`,
    `Role: ${roleLabel}`,
    ...(cleanMessage ? ['', `Message from your administrator:`, cleanMessage] : []),
    '',
    `Accept your invitation, set your password, and access ${params.organizationName} here:`,
    safeActionUrl,
    ...(cleanExpiresNote ? ['', cleanExpiresNote] : []),
    ...(cleanWebsite ? ['', `Portal URL: ${cleanWebsite}/`] : []),
    '',
    'If you were not expecting this invitation, you can safely ignore this email.',
  ].join('\n')

  return {
    from: params.from,
    to: [cleanEmail],
    subject,
    html,
    text,
  }
}

export function chunkBatchItems<T>(items: readonly T[], maxChunkSize = 25): T[][] {
  const safeSize = Math.max(1, Math.min(RESEND_MAX_BATCH_SIZE, Math.floor(maxChunkSize)))
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += safeSize) {
    chunks.push(items.slice(i, i + safeSize))
  }
  return chunks
}

export function parseResendBatchResponse(
  rawBody: string,
  expectedCount: number,
): { ok: true; ids: Array<string | undefined> } | { ok: false; error: string } {
  try {
    const parsed = JSON.parse(rawBody) as {
      data?: Array<{ id?: string }>
      message?: string
      name?: string
    }
    if (!Array.isArray(parsed.data) || parsed.data.length !== expectedCount) {
      return {
        ok: false,
        error: parsed.message || `Unexpected Resend batch response count (expected ${expectedCount}, got ${parsed.data?.length ?? 0}).`,
      }
    }
    return {
      ok: true,
      ids: parsed.data.map((entry) => entry?.id),
    }
  } catch {
    return { ok: false, error: 'Resend batch API returned invalid JSON.' }
  }
}

const PLACEHOLDER_SECRET_PATTERN =
  /placeholder|changeme|replace[_-]?me|insert[_-]?key|your[_-]?(?:api|service[_-]?role|resend)[_-]?key|my[_-]?(?:resend|supabase)[_-]?key/i

export function isPlaceholderSecretValue(rawVal?: string): boolean {
  const trimmed = (rawVal ?? '').trim()
  if (!trimmed) return false
  return PLACEHOLDER_SECRET_PATTERN.test(trimmed)
}

export function inspectInviteServerConfig(env: Record<string, string | undefined>): {
  ok: boolean
  supabaseUrl: string
  serviceRoleKey: string
  missingSupabase: string[]
  missingResend: string[]
  errorMessage: string | null
} {
  const supabaseUrl = (env.SUPABASE_URL || env.VITE_SUPABASE_URL || '').trim()
  const rawServiceRoleKey = (env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  const serviceRoleKey =
    rawServiceRoleKey && !isPlaceholderSecretValue(rawServiceRoleKey) ? rawServiceRoleKey : ''

  const missingSupabase: string[] = []
  if (!supabaseUrl) missingSupabase.push('SUPABASE_URL (or VITE_SUPABASE_URL)')
  if (!serviceRoleKey) {
    missingSupabase.push(
      rawServiceRoleKey
        ? 'SUPABASE_SERVICE_ROLE_KEY (currently a placeholder)'
        : 'SUPABASE_SERVICE_ROLE_KEY',
    )
  }

  const rawResendKey = (env.RESEND_API_KEY || '').trim()
  const resendKey = rawResendKey && !isPlaceholderSecretValue(rawResendKey) ? rawResendKey : ''
  const missingResend: string[] = []
  if (!resendKey) {
    missingResend.push(
      rawResendKey ? 'RESEND_API_KEY (currently a placeholder)' : 'RESEND_API_KEY',
    )
  }

  const allMissing = [...missingSupabase, ...missingResend]
  const errorMessage =
    missingSupabase.length > 0
      ? `Server is not configured for invites yet — missing ${missingSupabase.join(' and ')}. Add ${missingSupabase.length > 1 ? 'these variables' : 'this variable'} in your hosting environment settings (Netlify, Vercel, or AI Studio Secrets) and redeploy.`
      : missingResend.length > 0
        ? `Resend is not configured on the server — missing ${missingResend.join(' and ')}. Add it in your hosting environment settings and redeploy.`
        : null

  return {
    ok: allMissing.length === 0,
    supabaseUrl,
    serviceRoleKey,
    missingSupabase,
    missingResend,
    errorMessage,
  }
}

