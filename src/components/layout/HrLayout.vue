<script setup lang="ts">
import ThemeToggle from '@/components/ThemeToggle.vue'
import VersionTag from '@/components/VersionTag.vue'
import BrandLogo from '@/components/BrandLogo.vue'
import TopSessionBar from '@/components/layout/TopSessionBar.vue'

const links = [
  { to: '/hr/overview', label: 'KPI & Analytics', short: 'Analytics', icon: '▦' },
  { to: '/hr/compliance', label: 'Compliance & Emails', short: 'Compliance', icon: '✓' },
]
</script>

<template>
  <div class="shell active">
    <aside class="rail">
      <BrandLogo size="md" subtitle="LMS · HR" />
      <nav class="rail-nav" aria-label="HR navigation">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink">
          <span>{{ l.icon }}</span> {{ l.label }}
        </RouterLink>
      </nav>
      <div class="rail-foot">
        <ThemeToggle variant="mini" />
        <div class="rail-foot-row">
          <VersionTag />
        </div>
      </div>
    </aside>

    <div class="main">
      <TopSessionBar subtitle="LMS · HR" role-label="HR · COMPANY-WIDE" />

      <RouterView />

      <nav class="mobile-tabbar">
        <RouterLink v-for="l in links" :key="l.to" :to="l.to" class="navlink">
          <span>{{ l.icon }}</span> {{ l.short }}
        </RouterLink>
      </nav>
    </div>
  </div>
</template>
