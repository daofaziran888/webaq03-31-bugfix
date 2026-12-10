<template>
  <div class="app-shell">
    <aside class="app-side">
      <h1 class="app-title">实验室分析记录</h1>
      <nav class="nav-list">
        <RouterLink v-for="item in navItems" :key="item.path" :to="item.path" class="nav-item">
          {{ item.label }}
        </RouterLink>
      </nav>
    </aside>
    <main class="app-main">
      <header class="app-head">
        <span class="head-desc">登记送检样品与检测项目，管理试剂标液与质控核查，生成分析报告与归档记录。</span>
        <div class="role-switch" data-testid="role-switch" role="group" aria-label="当前办理席位">
          <span class="role-switch-label">办理席位</span>
          <button
            v-for="role in ROLE_OPTIONS"
            :key="role.key"
            type="button"
            class="role-btn"
            :class="{ active: currentRole === role.key }"
            :data-testid="`role-${role.key}`"
            :title="role.hint"
            :aria-pressed="currentRole === role.key"
            @click="setRole(role.key)"
          >
            {{ role.label }}
          </button>
        </div>
      </header>
      <RouterView :key="$route.path" />
    </main>
  </div>
</template>

<script setup lang="ts">
import { ROLE_OPTIONS, currentRole, setRole } from '@/composables/useRole'

const navItems = [{ label: "运营概览", path: "/" }, { label: "样品登记", path: "/sample" }, { label: "检测项目", path: "/project" }, { label: "试剂管理", path: "/reagent" }, { label: "仪器登记", path: "/instrument" }, { label: "分析记录", path: "/analysis" }, { label: "标准曲线", path: "/curve" }, { label: "质控样", path: "/qc" }, { label: "空白实验", path: "/blank" }, { label: "平行样", path: "/parallel" }, { label: "结果复核", path: "/review" }, { label: "检测报告", path: "/report" }, { label: "温湿度记", path: "/room" }, { label: "废液记录", path: "/waste" }, { label: "器皿清洗", path: "/clean" }, { label: "标准溶液", path: "/solution" }, { label: "记录归档", path: "/archive" }, { label: "样品追溯", path: "/trace" }, { label: "分析交接", path: "/handover" }]
</script>
