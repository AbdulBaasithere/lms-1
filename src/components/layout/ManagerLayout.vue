<script setup lang="ts">
import { computed, onMounted } from 'vue'
import { useAuthStore } from '@/stores/auth'
import ThemeToggle from '@/components/ThemeToggle.vue'
import VersionTag from '@/components/VersionTag.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import TopSessionBar from '@/components/layout/TopSessionBar.vue'
import { useWidgetsStore } from '@/stores/widgets'

const auth = useAuthStore()
const widgets = useWidgetsStore()
onMounted(() => void widgets.load())

const allLinks = [
  { to: '/manager/overview', label: 'Team progress', short: 'Progress', icon: '▦' },
  { to: '/manager/heatmap', label: 'Team heatmap', short: 'Heatmap', icon: '🔥', widget: 'mgr.heatmap' },
  { to: '/manager/team', label: 'My Team', short: 'Team', icon: '👥' },
]
const links = computed(() => allLinks.filter((l) => !('widget' in l) || widgets.isVisible(l.widget as string)))
</script>

<template>
  <div class="shell active">
    <aside class="rail">
      <BrandLogo size="md" subtitle="LMS · Manager" />
      <nav class="rail-nav" aria-label="Manager navigation">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink"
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
      <TopSessionBar
        subtitle="LMS · Manager"
        :role-label="`${auth.profile?.department?.toUpperCase() || 'TEAM'} MANAGER`"
      />

      <RouterView />

      <nav class="mobile-tabbar">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink"
          ><span>{{ l.icon }}</span> {{ l.short }}</RouterLink
        >
      </nav>
    </div>
  </div>
</template>
