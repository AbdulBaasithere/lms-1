<script setup lang="ts">
import { ref, computed, onMounted, watch } from 'vue'
import { useAuthStore } from '@/stores/auth'
import { loadTrackData, pendingMilestones } from '@/lib/quiz'
import ThemeToggle from '@/components/ThemeToggle.vue'
import NotificationsBell from '@/components/NotificationsBell.vue'
import VersionTag from '@/components/VersionTag.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import WeeklyGoal from '@/components/WeeklyGoal.vue'
import TopSessionBar from '@/components/layout/TopSessionBar.vue'
import OnboardingTourModal from '@/components/OnboardingTourModal.vue'
import { useOnboardingTour } from '@/composables/useOnboardingTour'
import { useWidgetsStore } from '@/stores/widgets'

const auth = useAuthStore()
const hasPendingQuiz = ref(false)
const widgets = useWidgetsStore()
const tour = useOnboardingTour()

onMounted(async () => {
  void widgets.load()
  if (!auth.profile) return
  tour.maybeStartFirstLoginTour('employee', auth.profile.id)
  const { track, completions, attempts, grants } = await loadTrackData(auth.profile.id, auth.profile.department)
  hasPendingQuiz.value = pendingMilestones(track, completions, attempts, grants).length > 0
})

watch(
  () => auth.profile?.id,
  (id) => {
    if (id) tour.maybeStartFirstLoginTour('employee', id)
  },
)

const allLinks = [
  { to: '/app/dashboard', label: 'Dashboard', short: 'Home', icon: '▦' },
  { to: '/app/catalog', label: 'Course catalog', short: 'Courses', icon: '▤' },
  { to: '/app/modules', label: 'My learning', short: 'Learning', icon: '▶', dot: true },
  { to: '/app/badges', label: 'Certificates & badges', short: 'Badges', icon: '🏆', widget: 'emp.certs' },
  { to: '/app/calendar', label: 'Deadlines', short: 'Dates', icon: '📅', widget: 'emp.calendar' },
  { to: '/app/account', label: 'Account', short: 'Account', icon: '⚙' },
  { to: '/app/tutorials', label: 'Academy tutorials', short: 'Academy', icon: '🎬', widget: 'emp.tutorials' },
]

const links = computed(() => allLinks.filter((l) => !('widget' in l) || widgets.isVisible(l.widget as string)))
</script>

<template>
  <div class="shell active">
    <aside class="rail">
      <BrandLogo size="md" subtitle="LMS" />
      <nav class="rail-nav" aria-label="Employee navigation">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink" style="position: relative"
          ><span>{{ l.icon }}</span> {{ l.label }}
          <span v-if="l.dot && hasPendingQuiz" class="navlink-dot"></span
        ></RouterLink>
        <NotificationsBell variant="navlink" />
        <WeeklyGoal />
      </nav>
      <div class="rail-foot">
        <ThemeToggle variant="mini" />
        <div class="rail-foot-row">
          <VersionTag />
        </div>
      </div>
    </aside>

    <div class="main">
      <TopSessionBar
        subtitle="LMS"
        :role-label="auth.profile?.department?.toUpperCase() || 'EMPLOYEE'"
        show-notifications
      />

      <RouterView />

      <nav class="mobile-tabbar">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink" style="position: relative"
          ><span>{{ l.icon }}</span> {{ l.short }}
          <span v-if="l.dot && hasPendingQuiz" class="navlink-dot"></span
        ></RouterLink>
      </nav>
    </div>
    <OnboardingTourModal />
  </div>
</template>
