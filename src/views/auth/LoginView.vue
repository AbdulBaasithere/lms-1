<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { supabaseConfigured, hasSecretKeyInClient } from '@/lib/supabase'
import { loadDepartments } from '@/lib/departments'
import { APP_VERSION } from '@/lib/version'
import ThemeToggle from '@/components/ThemeToggle.vue'

const route = useRoute()
const router = useRouter()
const auth = useAuthStore()

const departments = ref<string[]>([])
const mode = ref<'signin' | 'signup'>('signin')
const email = ref('')
const password = ref('')
const fullName = ref('')
const department = ref('')
const error = ref('')
const busy = ref(false)

const buildVersionLabel = computed(() => `BUILD_VER_${APP_VERSION.replace(/^v/i, '')}`)

onMounted(async () => {
  const hashParams =
    typeof window !== 'undefined' && window.location.hash
      ? new URLSearchParams(window.location.hash.replace(/^#/, ''))
      : new URLSearchParams()

  if (route.query.token_hash || route.query.code || hashParams.get('access_token')) {
    await router.replace({
      path: '/accept-invite',
      query: route.query,
      hash: typeof window !== 'undefined' ? window.location.hash : '',
    })
    return
  }

  const forwardedErr =
    (typeof route.query.auth_error === 'string' && route.query.auth_error) ||
    (typeof route.query.error_description === 'string' && route.query.error_description) ||
    hashParams.get('error_description') ||
    hashParams.get('error')
  if (forwardedErr) {
    error.value = forwardedErr
  }

  departments.value = (await loadDepartments()).map((d) => d.name)
  department.value = departments.value[0] ?? ''
})

function switchMode(nextMode: 'signin' | 'signup') {
  error.value = ''
  mode.value = nextMode
}

async function submit() {
  error.value = ''
  busy.value = true
  try {
    if (mode.value === 'signin') {
      await auth.signIn(email.value, password.value)
      if (auth.role === 'admin') router.push('/admin')
      else if (auth.role === 'manager') router.push('/manager')
      else if (auth.role === 'hr') router.push('/hr')
      else router.push('/app')
    } else {
      const data = await auth.signUp(email.value, password.value, fullName.value, department.value)
      if (data?.session) {
        if (auth.role === 'admin') router.push('/admin')
        else if (auth.role === 'manager') router.push('/manager')
        else if (auth.role === 'hr') router.push('/hr')
        else router.push('/app')
      } else {
        error.value = 'Check your inbox to confirm your email, then sign in.'
        mode.value = 'signin'
      }
    }
  } catch (e) {
    const msg = e instanceof Error ? e.message : 'Something went wrong.'
    if (msg.toLowerCase().includes('forbidden use of secret') || hasSecretKeyInClient) {
      error.value =
        "Supabase blocked this request: VITE_SUPABASE_ANON_KEY must be the 'anon' public key (starts with eyJ... or sb_publishable_), not the secret service-role key (sb_secret_...)."
    } else if (msg.toLowerCase().includes('rate limit')) {
      error.value =
        "Supabase email rate limit reached (shared SMTP has an hourly limit). You can disable 'Confirm email' in Supabase Dashboard → Authentication → Providers → Email to sign up instantly without needing an email."
    } else {
      error.value = msg
    }
  } finally {
    busy.value = false
  }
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
          <h1>{{ mode === 'signin' ? 'Sign in' : 'Create account' }}</h1>
          <p class="subtext">Captain LMS Portal</p>
        </div>

        <div v-if="hasSecretKeyInClient" class="warning-strip" role="alert">
          SYSTEM: Secret key detected in browser config. Replace VITE_SUPABASE_ANON_KEY with the anon public key.
        </div>
        <div v-else-if="!supabaseConfigured" class="warning-strip" role="status">
          SYSTEM: Supabase not connected. Copy .env.example to .env.local or configure environment variables.
        </div>

        <form @submit.prevent="submit">
          <div v-if="mode === 'signup'" class="input-group">
            <label class="input-label" for="auth-fullname">Full Name</label>
            <input
              id="auth-fullname"
              v-model="fullName"
              type="text"
              placeholder="Alex Rivera"
              required
            />
          </div>

          <div class="input-group">
            <label class="input-label" for="auth-email">Identity / Email</label>
            <input
              id="auth-email"
              v-model="email"
              type="email"
              placeholder="user@organization.com"
              autocomplete="email"
              required
            />
          </div>

          <div class="input-group">
            <label class="input-label" for="auth-password">Security / Password</label>
            <input
              id="auth-password"
              v-model="password"
              type="password"
              placeholder="••••••••"
              autocomplete="current-password"
              required
              minlength="6"
            />
          </div>

          <div v-if="mode === 'signup'" class="input-group">
            <label class="input-label" for="auth-department">Department</label>
            <select id="auth-department" v-model="department">
              <option v-for="d in departments" :key="d" :value="d">{{ d }}</option>
            </select>
          </div>

          <p v-if="error" class="auth-error" role="alert">{{ error }}</p>

          <button class="btn-submit" type="submit" :disabled="busy">
            {{ busy ? 'Please wait…' : mode === 'signin' ? 'Sign in' : 'Create account' }}
          </button>
        </form>

        <p class="footer-links">
          <template v-if="mode === 'signin'">
            New to the system?
            <button type="button" @click="switchMode('signup')">Register account</button>
          </template>
          <template v-else>
            Already have an account?
            <button type="button" @click="switchMode('signin')">Sign in</button>
          </template>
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
  margin-bottom: 32px;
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
  font-size: 2.25rem;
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

.warning-strip {
  background: rgba(221, 51, 51, 0.1);
  border: 1px solid rgba(221, 51, 51, 0.25);
  color: var(--accent-text);
  padding: 12px 14px;
  font-family: 'IBM Plex Mono', monospace;
  font-size: 0.75rem;
  line-height: 1.45;
  border-radius: 10px;
  margin-bottom: 24px;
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

.form-side input,
.form-side select {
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

.form-side select {
  padding-right: 36px;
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

.form-side input::placeholder {
  color: var(--ink-soft);
  opacity: 0.65;
}

.form-side input:focus,
.form-side select:focus {
  outline: none;
  border-color: var(--accent);
}

.auth-error {
  color: var(--accent-text);
  font-size: 0.84rem;
  margin-bottom: 14px;
  line-height: 1.45;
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
