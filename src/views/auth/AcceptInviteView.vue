<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { supabase } from '@/lib/supabase'
import { VALID_INVITE_VERIFICATION_TYPES, type InviteVerificationType } from '@/lib/resendBatch'
import { APP_VERSION } from '@/lib/version'
import ThemeToggle from '@/components/ThemeToggle.vue'

type ViewState = 'confirm_invite' | 'set_password' | 'processing' | 'error'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const viewState = ref<ViewState>('processing')
const password = ref('')
const confirmPassword = ref('')
const error = ref('')
const busy = ref(false)
const statusText = ref('Preparing your invitation…')

const tokenHash = ref('')
const signedInviteToken = ref('')
const invitedEmail = ref('')
const invitedExpiresAt = ref<string | null>(null)
const verificationType = ref<InviteVerificationType>('invite')

const buildVersionLabel = computed(() => `BUILD_VER_${APP_VERSION.replace(/^v/i, '')}`)
const inviteExpiryLabel = computed(() => {
  if (!invitedExpiresAt.value) return ''
  const dt = new Date(invitedExpiresAt.value)
  if (!Number.isFinite(dt.getTime())) return ''
  return `Valid until ${dt.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}`
})

function homeRouteForRole(role: string | null): string {
  if (role === 'admin') return '/admin'
  if (role === 'manager') return '/manager'
  if (role === 'hr') return '/hr'
  return '/app/dashboard'
}

function readHashParams(): URLSearchParams {
  if (typeof window === 'undefined' || !window.location.hash) return new URLSearchParams()
  const rawHash = window.location.hash.replace(/^#/, '')
  return new URLSearchParams(rawHash)
}

function formatInviteError(rawMsg: string): string {
  const lower = rawMsg.toLowerCase()
  if (lower.includes('expired') || lower.includes('otp_expired') || lower.includes('token has expired')) {
    return 'This invitation link has expired. Ask your administrator to resend your invite, or sign in below if your account is already active.'
  }
  if (lower.includes('invalid') && (lower.includes('token') || lower.includes('otp'))) {
    return 'This invitation link has already been used or is invalid. Sign in below with your email and password, or request a new invite.'
  }
  return rawMsg || 'Could not verify your invitation link.'
}

onMounted(async () => {
  const hashParams = readHashParams()
  const urlError =
    (typeof route.query.error_description === 'string' && route.query.error_description) ||
    (typeof route.query.error === 'string' && route.query.error) ||
    hashParams.get('error_description') ||
    hashParams.get('error')

  if (urlError) {
    error.value = formatInviteError(urlError)
    viewState.value = 'error'
    return
  }

  const rawSignedInvite = typeof route.query.invite === 'string' ? route.query.invite.trim() : ''
  if (rawSignedInvite) {
    signedInviteToken.value = rawSignedInvite
    statusText.value = 'Checking your invitation…'
    const inspectResult = await callAcceptInviteEndpoint({ action: 'inspect', token: rawSignedInvite })
    if (inspectResult.reachedServer && !inspectResult.ok) {
      error.value = inspectResult.error
      viewState.value = 'error'
      return
    }
    if (inspectResult.ok) {
      if (typeof inspectResult.data.email === 'string') invitedEmail.value = inspectResult.data.email
      if (typeof inspectResult.data.expiresAt === 'string') invitedExpiresAt.value = inspectResult.data.expiresAt
    }
    viewState.value = 'confirm_invite'
    return
  }

  const rawTokenHash = typeof route.query.token_hash === 'string' ? route.query.token_hash.trim() : ''
  const rawType = (typeof route.query.type === 'string' ? route.query.type.trim().toLowerCase() : 'invite') as InviteVerificationType

  if (rawTokenHash) {
    if (!VALID_INVITE_VERIFICATION_TYPES.has(rawType)) {
      error.value = 'This invitation link has an unsupported verification type. Please request a fresh invite.'
      viewState.value = 'error'
      return
    }
    tokenHash.value = rawTokenHash
    verificationType.value = rawType
    viewState.value = 'confirm_invite'
    return
  }

  // Fallback for legacy Supabase PKCE (?code=...) or implicit (#access_token=...) callbacks
  const code = typeof route.query.code === 'string' ? route.query.code.trim() : ''
  if (code) {
    statusText.value = 'Verifying your invitation…'
    const { data, error: exchangeErr } = await supabase.auth.exchangeCodeForSession(code)
    if (exchangeErr || !data.session) {
      error.value = formatInviteError(exchangeErr?.message || 'Could not verify invitation code.')
      viewState.value = 'error'
      return
    }
    viewState.value = 'set_password'
    return
  }

  const accessToken = hashParams.get('access_token')
  const refreshToken = hashParams.get('refresh_token')
  if (accessToken && refreshToken) {
    statusText.value = 'Completing sign-in…'
    const { data, error: sessionErr } = await supabase.auth.setSession({
      access_token: accessToken,
      refresh_token: refreshToken,
    })
    if (sessionErr || !data.session) {
      error.value = formatInviteError(sessionErr?.message || 'Could not restore invitation session.')
      viewState.value = 'error'
      return
    }
    viewState.value = 'set_password'
    return
  }

  if (auth.loading) await auth.fetchProfile()
  if (auth.isLoggedIn) {
    await router.replace(homeRouteForRole(auth.role))
    return
  }

  error.value = 'This invitation link is incomplete or missing its verification token. Open the full link from your invitation email, or sign in below.'
  viewState.value = 'error'
})

function validateOptionalPassword(): string | null {
  if (!password.value && !confirmPassword.value) return null
  if (password.value.length < 6) {
    return 'Password must be at least 6 characters.'
  }
  if (password.value !== confirmPassword.value) {
    return 'Passwords do not match.'
  }
  return null
}

interface AcceptInviteApiResponse {
  ok?: boolean
  error?: string
  code?: string
  confirmed?: boolean
  email?: string
  expiresAt?: string | null
  token_hash?: string
  verification_type?: InviteVerificationType
}

async function callAcceptInviteEndpoint(payload: {
  action: 'inspect' | 'accept'
  token: string
  password?: string
}): Promise<
  | { reachedServer: true; ok: true; data: AcceptInviteApiResponse }
  | { reachedServer: true; ok: false; error: string; code?: string; confirmed?: boolean }
  | { reachedServer: false; ok: false; error: string }
> {
  const endpoints = ['/api/accept-invite', '/.netlify/functions/accept-invite']
  let lastError = 'Could not reach the invitation service.'
  for (const url of endpoints) {
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const contentType = res.headers.get('content-type') || ''
      if (!contentType.includes('application/json')) {
        continue
      }
      const data = (await res.json()) as AcceptInviteApiResponse
      if (res.ok && data.ok) {
        return { reachedServer: true, ok: true, data }
      }
      if (res.status === 404 && data.code === 'not_found') {
        continue
      }
      return {
        reachedServer: true,
        ok: false,
        error: data.error || 'Could not verify your invitation link.',
        code: data.code,
        confirmed: Boolean(data.confirmed),
      }
    } catch {
      lastError = 'Could not reach the invitation service. Check your connection and try again.'
    }
  }
  return { reachedServer: false, ok: false, error: lastError }
}

async function acceptInvite() {
  error.value = ''
  const validationErr = validateOptionalPassword()
  if (validationErr) {
    error.value = validationErr
    return
  }

  busy.value = true
  try {
    if (viewState.value === 'confirm_invite' && signedInviteToken.value) {
      const apiRes = await callAcceptInviteEndpoint({
        action: 'accept',
        token: signedInviteToken.value,
        ...(password.value ? { password: password.value } : {}),
      })
      if (!apiRes.ok) {
        error.value = apiRes.error
        if (
          apiRes.reachedServer &&
          (apiRes.confirmed ||
            apiRes.code === 'already_used' ||
            apiRes.code === 'expired_token' ||
            apiRes.code === 'invalid_token' ||
            apiRes.code === 'deactivated')
        ) {
          viewState.value = 'error'
        }
        return
      }
      const nextTokenHash = apiRes.data.token_hash?.trim()
      const nextType = apiRes.data.verification_type || 'magiclink'
      if (!nextTokenHash || !VALID_INVITE_VERIFICATION_TYPES.has(nextType)) {
        error.value = 'Your account was activated, but we could not start your session automatically. Please sign in below.'
        viewState.value = 'error'
        return
      }
      const { data, error: verifyErr } = await supabase.auth.verifyOtp({
        token_hash: nextTokenHash,
        type: nextType,
      })
      if (verifyErr || !data.session) {
        error.value = formatInviteError(verifyErr?.message || 'Verification failed.')
        return
      }
    } else if (viewState.value === 'confirm_invite') {
      const { data, error: verifyErr } = await supabase.auth.verifyOtp({
        token_hash: tokenHash.value,
        type: verificationType.value,
      })
      if (verifyErr || !data.session) {
        error.value = formatInviteError(verifyErr?.message || 'Verification failed.')
        return
      }
      // OTP is now verified and active session exists; if password update fails below, stay in set_password mode
      if (password.value) {
        const { error: pwErr } = await supabase.auth.updateUser({ password: password.value })
        if (pwErr) {
          viewState.value = 'set_password'
          error.value = `Your account is confirmed, but the password could not be saved: ${pwErr.message}`
          return
        }
      }
    } else if (viewState.value === 'set_password' && password.value) {
      const { error: pwErr } = await supabase.auth.updateUser({ password: password.value })
      if (pwErr) {
        error.value = pwErr.message
        return
      }
    }

    await auth.fetchProfile()
    if (!auth.isLoggedIn) {
      error.value = 'Your invitation was accepted, but your profile is not active yet. Try signing in below or contact your administrator.'
      return
    }
    await router.replace(homeRouteForRole(auth.role))
  } catch (err) {
    error.value = err instanceof Error ? formatInviteError(err.message) : 'Something went wrong while activating your account.'
  } finally {
    busy.value = false
  }
}

function goToLogin() {
  router.push('/login')
}
</script>

<template>
  <main class="auth-page">
    <div class="ambient-glow" aria-hidden="true"></div>

    <div class="auth-container">
      <section class="form-side">
        <div class="mobile-theme-wrap">
          <ThemeToggle variant="icon" />
        </div>

        <div class="brand-header">
          <div class="brand-icon">
            <img
              src="/assets/aistudio/captain-logo_d6af1701.png"
              alt="Captain LMS"
              referrerpolicy="no-referrer"
            />
          </div>
          <h1>
            {{
              viewState === 'error'
                ? 'Invitation issue'
                : viewState === 'processing'
                  ? 'Opening invitation'
                  : viewState === 'set_password'
                    ? 'Set your password'
                    : 'Accept invitation'
            }}
          </h1>
          <p class="subtext">Captain LMS Portal</p>
        </div>

        <div v-if="viewState === 'processing'" class="status-box" role="status">
          {{ statusText }}
        </div>

        <div v-else-if="viewState === 'error'" class="error-panel">
          <p class="auth-error" role="alert">{{ error }}</p>
          <button class="btn-submit" type="button" @click="goToLogin">
            Go to Sign In
          </button>
        </div>

        <form v-else @submit.prevent="acceptInvite">
          <div v-if="invitedEmail || inviteExpiryLabel" class="invite-meta">
            <div v-if="invitedEmail">Account: {{ invitedEmail }}</div>
            <div v-if="inviteExpiryLabel" class="invite-meta-sub">{{ inviteExpiryLabel }}</div>
          </div>
          <p class="invite-hint">
            {{
              viewState === 'set_password'
                ? 'Your invitation is verified. Set a password so you can sign in anytime, or continue straight to your dashboard.'
                : 'Choose a password for future sign-ins (optional), then activate your account.'
            }}
          </p>

          <div class="input-group">
            <label class="input-label" for="invite-password">Password (Optional)</label>
            <input
              id="invite-password"
              v-model="password"
              type="password"
              placeholder="At least 6 characters"
              autocomplete="new-password"
            />
          </div>

          <div class="input-group">
            <label class="input-label" for="invite-password-confirm">Confirm Password</label>
            <input
              id="invite-password-confirm"
              v-model="confirmPassword"
              type="password"
              placeholder="Re-enter password"
              autocomplete="new-password"
            />
          </div>

          <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

          <button class="btn-submit" type="submit" :disabled="busy">
            {{
              busy
                ? 'Activating account…'
                : password
                  ? 'Save Password & Enter LMS'
                  : 'Accept Invitation & Enter LMS'
            }}
          </button>
        </form>

        <p class="footer-links">
          Already activated your account?
          <button type="button" @click="goToLogin">Sign in</button>
        </p>
      </section>

      <section class="info-side">
        <div class="theme-control">
          <ThemeToggle variant="icon" />
        </div>

        <div class="quote-container">
          <div class="quote-icon" aria-hidden="true">&ldquo;</div>
          <p class="quote-text">
            Everyone used to sit through the same videos, whether it applied to them or not. Now each team
            sees their own training, and nothing else.
          </p>

          <div class="auth-badge-grid" aria-label="Achievement milestones">
            <div class="auth-badge" title="Bronze milestone">🥉</div>
            <div class="auth-badge" title="Silver milestone">🥈</div>
            <div class="auth-badge" title="Gold milestone">🥇</div>
            <div class="auth-badge" title="Diamond milestone">💎</div>
            <div class="auth-badge" title="Champion milestone">🏆</div>
          </div>
        </div>

        <div class="v-badge" title="Captain LMS version">{{ buildVersionLabel }}</div>
      </section>
    </div>
  </main>
</template>

<style scoped>
.auth-page {
  min-height: 100vh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  position: relative;
  overflow-x: hidden;
}

.ambient-glow {
  position: fixed;
  inset: 0;
  background: var(--ambient-glow);
  pointer-events: none;
  z-index: 0;
}

.auth-container {
  position: relative;
  z-index: 1;
  width: 100%;
  max-width: 1000px;
  display: grid;
  grid-template-columns: 420px 1fr;
  background: var(--surface);
  border: 1px solid var(--border);
  border-radius: 24px;
  overflow: hidden;
  box-shadow: 0 32px 64px -16px rgba(0, 0, 0, 0.45);
}

.form-side {
  position: relative;
  padding: 52px 54px;
  border-right: 1px solid var(--border);
}

.mobile-theme-wrap {
  display: none;
}

.brand-header {
  margin-bottom: 24px;
}

.brand-icon {
  width: 48px;
  height: 48px;
  background: #ffffff;
  border: 1px solid var(--border);
  padding: 7px;
  border-radius: 12px;
  margin-bottom: 18px;
  display: flex;
  align-items: center;
  justify-content: center;
}

.brand-icon img {
  width: 100%;
  height: 100%;
  object-fit: contain;
  display: block;
}

h1 {
  font-family: var(--font-heading);
  font-size: 2.15rem;
  font-weight: 800;
  letter-spacing: -0.015em;
  margin-bottom: 8px;
  line-height: 1.08;
  color: var(--ink);
}

.subtext {
  color: var(--ink-soft);
  font-size: 0.92rem;
}

.invite-meta {
  font-family: 'IBM Plex Mono', monospace;
  font-size: 0.74rem;
  color: var(--ink);
  margin-bottom: 12px;
  line-height: 1.5;
  word-break: break-word;
}

.invite-meta-sub {
  color: var(--ink-soft);
}

.invite-hint,
.status-box {
  color: var(--ink-soft);
  font-size: 0.9rem;
  line-height: 1.5;
  margin-bottom: 20px;
}

.input-group {
  margin-bottom: 18px;
}

.input-label {
  font-family: 'IBM Plex Mono', monospace;
  font-size: 0.7rem;
  text-transform: uppercase;
  letter-spacing: 0.1em;
  color: var(--ink-soft);
  margin-bottom: 8px;
  display: block;
}

.form-side input {
  width: 100%;
  background: var(--paper);
  border: 1px solid var(--border);
  border-radius: 12px;
  padding: 13px 16px;
  color: var(--ink);
  font-size: 0.95rem;
  font-family: inherit;
  transition: border-color 0.2s ease;
}

.form-side input::placeholder {
  color: var(--ink-soft);
  opacity: 0.65;
}

.form-side input:focus {
  outline: none;
  border-color: var(--accent);
}

.theme-control :deep(.theme-cycle-btn),
.mobile-theme-wrap :deep(.theme-cycle-btn) {
  width: 40px;
  height: 40px;
  display: grid;
  place-items: center;
  border-radius: 11px;
  background: var(--paper);
  border: 1px solid var(--border);
  color: var(--ink);
}

.theme-control :deep(.theme-cycle-btn:hover),
.mobile-theme-wrap :deep(.theme-cycle-btn:hover) {
  border-color: var(--accent);
}

.auth-error {
  color: var(--accent-text);
  font-size: 0.86rem;
  margin-bottom: 14px;
  line-height: 1.48;
}

.btn-submit {
  width: 100%;
  background: var(--accent);
  color: #ffffff;
  border: none;
  padding: 15px 18px;
  border-radius: 12px;
  font-weight: 600;
  font-size: 0.98rem;
  font-family: inherit;
  cursor: pointer;
  margin-top: 8px;
  transition: background-color 0.16s cubic-bezier(0.16, 1, 0.3, 1), transform 0.12s ease;
}

.btn-submit:hover:not(:disabled) {
  background: var(--accent-hover);
}

.btn-submit:active:not(:disabled) {
  transform: translateY(1px);
}

.btn-submit:disabled {
  opacity: 0.55;
  cursor: not-allowed;
}

.footer-links {
  margin-top: 22px;
  font-size: 0.85rem;
  color: var(--ink-soft);
  text-align: center;
}

.footer-links button {
  background: none;
  border: none;
  color: var(--ink);
  font-weight: 600;
  font-size: inherit;
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
  margin-left: 4px;
}

.footer-links button:hover {
  color: var(--accent-text);
}

.info-side {
  padding: 60px;
  display: flex;
  flex-direction: column;
  justify-content: center;
  background: linear-gradient(135deg, rgba(22, 22, 26, 0) 0%, rgba(221, 51, 51, 0.06) 100%);
  position: relative;
}

.theme-control {
  position: absolute;
  top: 26px;
  right: 26px;
}

.quote-container {
  position: relative;
  z-index: 2;
}

.quote-icon {
  color: var(--accent);
  font-size: 3.25rem;
  font-family: Georgia, serif;
  line-height: 1;
  margin-bottom: -8px;
  opacity: 0.55;
}

.quote-text {
  font-size: 1.45rem;
  font-weight: 400;
  line-height: 1.45;
  letter-spacing: -0.015em;
  color: var(--ink);
  margin-bottom: 36px;
}

.auth-badge-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.auth-badge {
  width: 50px;
  height: 50px;
  border-radius: 16px;
  background: var(--surface-sunken);
  border: 1px solid var(--border);
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 1.25rem;
}

.v-badge {
  position: absolute;
  bottom: 26px;
  right: 26px;
  font-family: var(--font-numeric);
  font-variant-numeric: tabular-nums;
  font-size: 0.68rem;
  letter-spacing: 0.04em;
  color: var(--ink-soft);
  background: var(--paper);
  padding: 4px 11px;
  border-radius: 99px;
  border: 1px solid var(--border);
}

@media (max-width: 860px) {
  .auth-container {
    grid-template-columns: 1fr;
    max-width: 520px;
  }

  .form-side {
    padding: 36px 28px;
    border-right: none;
    border-bottom: 1px solid var(--border);
  }

  .mobile-theme-wrap {
    display: block;
    position: absolute;
    top: 24px;
    right: 24px;
  }

  .info-side {
    padding: 32px 28px 56px;
  }

  .theme-control {
    display: none;
  }

  .quote-text {
    font-size: 1.15rem;
    margin-bottom: 24px;
  }

  .v-badge {
    bottom: 18px;
    right: 24px;
  }
}

@media (max-width: 480px) {
  .auth-page {
    padding: 16px;
  }

  .form-side {
    padding: 28px 20px;
  }

  .info-side {
    padding: 24px 20px 52px;
  }

  .auth-badge {
    width: 44px;
    height: 44px;
    border-radius: 13px;
  }
}
</style>
