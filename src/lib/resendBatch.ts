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
}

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

export function buildInviteEmailPayload(params: InviteEmailParams): ResendEmailObject {
  const firstName = params.fullName.trim().split(/\s+/)[0] || params.fullName.trim() || 'there'
  const safeOrg = escapeHtmlForEmail(params.organizationName)
  const safeName = escapeHtmlForEmail(firstName)
  const safeDept = escapeHtmlForEmail(params.department || 'General')
  const safeRole = escapeHtmlForEmail((params.role || 'employee').toUpperCase())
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
  const websiteLineHtml = cleanWebsite
    ? `<p style="margin: 14px 0 0; font-size: 12.5px; color: #64748b;">Portal: <a href="${escapeHtmlForEmail(`${cleanWebsite}/`)}" style="color: #2f5be8;">${escapeHtmlForEmail(`${cleanWebsite}/`)}</a></p>`
    : ''
  const cleanExpiresNote = (params.expiresNote ?? '').trim()
  const expiresNoteHtml = cleanExpiresNote
    ? `<p style="margin: 10px 0 0; font-size: 12.5px; color: #475569;">${escapeHtmlForEmail(cleanExpiresNote)}</p>`
    : ''

  const subject = `You're invited to ${params.organizationName}`
  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 560px; margin: 0 auto; padding: 24px; color: #172033; line-height: 1.55;">
      <div style="background: #0f1b33; color: #ffffff; padding: 16px 22px; border-radius: 12px 12px 0 0;">
        <table role="presentation" cellspacing="0" cellpadding="0" border="0">
          <tr>
            <td style="background-color: #ffffff; border-radius: 8px; padding: 5px 9px; vertical-align: middle;">
              <img src="${safeLogoUrl}" alt="${safeOrg} Logo" height="28" style="display: block; height: 28px; width: auto; border: 0; outline: none; text-decoration: none;" />
            </td>
            <td style="padding-left: 12px; vertical-align: middle;">
              <strong style="font-size: 16px; letter-spacing: 0.2px; color: #ffffff;">${safeOrg}</strong>
            </td>
          </tr>
        </table>
      </div>
      <div style="border: 1px solid #e2e8f0; border-top: none; border-radius: 0 0 12px 12px; padding: 24px; background: #ffffff;">
        <h2 style="margin: 0 0 12px; font-size: 20px; color: #0f1b33;">Welcome, ${safeName}</h2>
        <p style="margin: 0 0 14px;">You have been invited to join <strong>${safeOrg}</strong>. Open the link below to activate your account and set your password.</p>
        <p style="margin: 0 0 18px; font-size: 14px; color: #475569;">
          <strong>Department:</strong> ${safeDept}<br />
          <strong>Role:</strong> ${safeRole}
        </p>
        <p style="margin: 0 0 22px;">
          <a href="${safeLinkHtml}" style="display: inline-block; background: #2f5be8; color: #ffffff; text-decoration: none; font-weight: 600; padding: 12px 20px; border-radius: 8px;">
            Accept Invitation &amp; Open ${safeOrg}
          </a>
        </p>
        <p style="margin: 0 0 8px; font-size: 12.5px; color: #64748b;">
          If the button doesn't work, copy and paste this link into your browser:
        </p>
        <p style="margin: 0; font-size: 12px; word-break: break-all; color: #334155;">${safeLinkHtml}</p>
        ${expiresNoteHtml}
        ${websiteLineHtml}
      </div>
    </div>
  `.trim()

  const text = [
    `Welcome to ${params.organizationName}, ${firstName}!`,
    '',
    `Department: ${params.department || 'General'}`,
    `Role: ${params.role || 'employee'}`,
    '',
    `Accept your invitation, set your password, and access the LMS here:`,
    safeActionUrl,
    ...(cleanExpiresNote ? ['', cleanExpiresNote] : []),
    ...(cleanWebsite ? ['', `Portal URL: ${cleanWebsite}/`] : []),
  ].join('\n')

  return {
    from: params.from,
    to: [params.to.trim().toLowerCase()],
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

