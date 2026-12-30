<script setup lang="ts">
import { useRouter } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import { initialsOf } from '@/lib/employees'
import BrandLogo from '@/components/BrandLogo.vue'
import ThemeToggle from '@/components/ThemeToggle.vue'
import NotificationsBell from '@/components/NotificationsBell.vue'
import VersionTag from '@/components/VersionTag.vue'

withDefaults(
  defineProps<{
    subtitle: string
    roleLabel: string
    showNotifications?: boolean
  }>(),
  {
    showNotifications: false,
  },
)

const auth = useAuthStore()
const router = useRouter()

async function logout() {
  await auth.signOut()
  router.push('/login')
}
</script>

<template>
  <header class="session-topbar" aria-label="Session bar">
    <div class="session-mobile-brand">
      <BrandLogo size="sm" :subtitle="subtitle" />
    </div>

    <div class="session-actions">
      <div class="session-mobile-tools">
        <ThemeToggle variant="icon" />
        <NotificationsBell v-if="showNotifications" variant="icon" />
        <VersionTag />
      </div>

      <div class="session-user">
        <div class="avatar session-avatar">{{ initialsOf(auth.profile?.full_name) }}</div>
        <div class="session-user-meta">
          <div class="session-user-name">{{ auth.profile?.full_name }}</div>
          <div class="session-user-role">{{ roleLabel }}</div>
        </div>
      </div>

      <button type="button" class="session-logout-btn" @click="logout">
        <svg
          width="15"
          height="15"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="2.2"
          stroke-linecap="round"
          stroke-linejoin="round"
          aria-hidden="true"
        >
          <path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4" />
          <polyline points="16 17 21 12 16 7" />
          <line x1="21" y1="12" x2="9" y2="12" />
        </svg>
        <span>Sign out</span>
      </button>
    </div>
  </header>
</template>

<style scoped>
.session-topbar {
  position: sticky;
  top: 0;
  z-index: 40;
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
  padding: 12px 32px;
  margin: -10px -32px 18px;
  background: color-mix(in srgb, var(--paper) 90%, transparent);
  backdrop-filter: blur(10px);
  -webkit-backdrop-filter: blur(10px);
  border-bottom: 1px solid color-mix(in srgb, var(--border) 75%, transparent);
}

.session-mobile-brand,
.session-mobile-tools {
  display: none;
}

.session-actions {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
}

.session-user {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 4px 10px 4px 4px;
  border-radius: 999px;
  background: var(--surface);
  border: 1px solid var(--border);
  min-width: 0;
}

.session-avatar {
  width: 28px;
  height: 28px;
  font-size: 11px;
  flex: none;
}

.session-user-meta {
  min-width: 0;
  line-height: 1.15;
}

.session-user-name {
  font-size: 12.5px;
  font-weight: 700;
  color: var(--ink);
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
}

.session-user-role {
  font: 500 10px 'IBM Plex Mono', monospace;
  color: var(--ink-soft);
  letter-spacing: 0.03em;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  max-width: 180px;
}

.session-logout-btn {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  padding: 8px 13px;
  border-radius: 10px;
  border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--border));
  background: var(--danger-soft);
  color: var(--accent-text);
  font: 700 13px 'Plus Jakarta Sans', sans-serif;
  line-height: 1;
  cursor: pointer;
  white-space: nowrap;
  transition: background-color 0.14s ease, border-color 0.14s ease, color 0.14s ease, transform 0.12s ease;
}

.session-logout-btn:hover {
  background: var(--accent);
  border-color: var(--accent);
  color: #ffffff;
}

.session-logout-btn:active {
  transform: translateY(1px);
}

.session-logout-btn:focus-visible {
  outline: 2px solid var(--accent);
  outline-offset: 2px;
}

@media (max-width: 760px) {
  .session-topbar {
    justify-content: space-between;
    padding: 10px 12px;
    margin: 0 0 16px;
    background: var(--rail);
    color: #edeff3;
    border: 1px solid var(--border);
    border-radius: 14px;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
  }

  .session-mobile-brand {
    display: flex;
    align-items: center;
    min-width: 0;
  }

  .session-mobile-tools {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .session-user {
    display: none;
  }

  .session-actions {
    gap: 6px;
    flex: none;
  }

  .session-logout-btn {
    padding: 7px 10px;
    font-size: 12px;
    border-color: rgba(252, 165, 165, 0.45);
    background: rgba(221, 51, 51, 0.22);
    color: #fecaca;
  }

  .session-logout-btn:hover {
    background: var(--accent);
    border-color: var(--accent);
    color: #ffffff;
  }
}

@media (max-width: 440px) {
  .session-mobile-tools :deep(.version-tag) {
    display: none;
  }
}
</style>
