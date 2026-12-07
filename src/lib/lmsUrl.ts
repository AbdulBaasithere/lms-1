export const DEFAULT_LMS_BASE_URL = 'https://lmscaptain.netlify.app/'

const PLACEHOLDER_LMS_HOSTS = new Set([
  'lms.yourcompany.com',
  'your-lms-domain.com',
  'lms.captainandcompany.com',
  'yourcompany.com',
  'example.com',
])

const EPHEMERAL_HOST_PATTERN = /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/i

function isEphemeralOrPlaceholderUrl(raw: string): boolean {
  try {
    const parsed = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`)
    const host = parsed.hostname.toLowerCase()
    if (PLACEHOLDER_LMS_HOSTS.has(host)) return true
    if (EPHEMERAL_HOST_PATTERN.test(host)) return true
    if (host.endsWith('.run.app')) return true
    return false
  } catch {
    return true
  }
}

/**
 * Resolves the active LMS public base URL for monitoring & notification emails.
 * Falls back to https://lmscaptain.netlify.app/ whenever the stored URL is empty,
 * still set to a placeholder domain (such as lms.yourcompany.com), or an ephemeral local/preview host.
 */
export function resolveEffectiveLmsBaseUrl(
  configured: string | null | undefined,
  fallbackOrigin?: string | null,
): string {
  const trimmed = (configured ?? '').trim()
  if (trimmed && !isEphemeralOrPlaceholderUrl(trimmed)) {
    return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`
  }

  const origin = (fallbackOrigin ?? '').trim()
  if (origin && !isEphemeralOrPlaceholderUrl(origin)) {
    return /^https?:\/\//i.test(origin) ? origin : `https://${origin}`
  }

  return DEFAULT_LMS_BASE_URL
}
