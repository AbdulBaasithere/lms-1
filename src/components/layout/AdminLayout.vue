<script setup lang="ts">
import { useRoute } from 'vue-router'
import { useAuthStore } from '@/stores/auth'
import ThemeToggle from '@/components/ThemeToggle.vue'
import VersionTag from '@/components/VersionTag.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import TopSessionBar from '@/components/layout/TopSessionBar.vue'
import { onMounted, watch } from 'vue'
import { useWidgetsStore } from '@/stores/widgets'
import OnboardingTourModal from '@/components/OnboardingTourModal.vue'
import { useOnboardingTour } from '@/composables/useOnboardingTour'

const auth = useAuthStore()
const widgets = useWidgetsStore()
const tour = useOnboardingTour()
onMounted(() => {
  void widgets.load()
  if (auth.profile?.id) tour.maybeStartFirstLoginTour('admin', auth.profile.id)
})
watch(
  () => auth.profile?.id,
  (id) => {
    if (id) tour.maybeStartFirstLoginTour('admin', id)
  },
)
const route = useRoute()

const links = [
  { to: '/admin/overview', label: 'Analytics', short: 'Analytics', icon: '▦' },
  { to: '/admin/monitoring', label: 'Monitoring & Alerts', short: 'Alerts', icon: '🔔' },
  { to: '/admin/employees', label: 'Employees', short: 'People', icon: '👥' },
  { to: '/admin/courses', label: 'Courses', short: 'Courses', icon: '🎓' },
  { to: '/admin/modules', label: 'Modules (lessons)', short: 'Lessons', icon: '▤' },
  { to: '/admin/audiences', label: 'Audiences', short: 'Audiences', icon: '🏷️' },
  { to: '/admin/certificates', label: 'Certificates', short: 'Certs', icon: '📜' },
  { to: '/admin/badges', label: 'Badges & Milestones', short: 'Badges', icon: '🎖️' },
  { to: '/admin/dashboard-settings', label: 'Dashboard Settings', short: 'Settings', icon: '⚙' },
  { to: '/admin/release-notes', label: 'Release Notes', short: 'Notes', icon: '📝' },
  { to: '/admin/tutorials', label: 'Academy Tutorials', short: 'Academy', icon: '🎬' },
]
</script>

<template>
  <div class="shell active">
    <aside class="rail">
      <BrandLogo size="md" subtitle="LMS · Admin" />
      <nav class="rail-nav" aria-label="Admin navigation">
        <RouterLink
          v-for="l in links"
          :key="l.to"
          :to="l.to"
          class="navlink"
          :class="{ active: l.to === '/admin/tutorials' && route.path.startsWith('/admin/tutorials/') }"
          ><span>{{ l.icon }}</span> {{ l.label }}</RouterLink
        >
      </nav>
      <div class="rail-foot">
        <ThemeToggle variant="mini" />
        <div class="rail-foot-row">
          <VersionTag />
        </div>
      </div>
    </aside>

    <div class="main">
      <TopSessionBar subtitle="LMS · Admin" role-label="ADMIN" />

      <RouterView />

      <nav class="mobile-tabbar">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink"
          ><span>{{ l.icon }}</span> {{ l.short }}</RouterLink
        >
      </nav>
    </div>
    <OnboardingTourModal />
  </div>
</template>
