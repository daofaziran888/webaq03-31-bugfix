<template>
  <section class="evidence-desk qc-usage-desk" data-testid="qc-usage-desk" aria-label="质控用液资格核验">
    <header class="evidence-desk-head">
      <div>
        <h3>质控用液资格核验台</h3>
        <p class="desk-desc">
          每笔质控只保留一个用液待核事项；复核员已接受的读数始终保留。
          经办可重新打开原质控查看补证是否已使读数可交付，或是否仍须原复核席认领补证。
        </p>
      </div>
      <button type="button" class="btn primary" data-testid="qc-refresh-cases" @click="refresh">刷新待核列表</button>
    </header>

    <div class="evidence-toolbar">
      <input
        v-model="keyword"
        type="search"
        class="search-input"
        data-testid="qc-evidence-query"
        placeholder="查询质控编号 / 旧瓶编号 / 事项号"
        aria-label="查询质控用液事项"
      />      <select v-model="statusFilter" class="select-input" data-testid="qc-status-filter" aria-label="按资格状态筛选">
        <option value="">全部状态</option>
        <option v-for="s in STATUS_OPTIONS" :key="s" :value="s">{{ s }}</option>
      </select>
      <span class="desk-count">待核 {{ pendingCount }} · 待认领 {{ claimCount }} · 可交付 {{ readyCount }} · 已交付 {{ deliveredCount }}</span>
    </div>

    <div v-if="!filteredCases.length" class="evidence-empty" data-testid="qc-cases-empty">
      暂无用液资格待核事项。可在下方质控清单行点击「用液确认」，选择实际使用的旧瓶发起办理。
    </div>

    <article
      v-for="c in filteredCases"
      :key="c.id"
      class="case-card"
      :class="{ 'case-highlight': highlightQcId === c.qcId }"
      :data-testid="`usage-case-card-${c.qcId}`"
      :data-status="c.status"
    >
      <header class="case-card-head">
        <span class="qual-badge" :class="badgeClass(c.status)" data-testid="qc-case-badge">{{ c.status }}</span>
        <span class="case-qc">质控 {{ c.qcNo }}</span>
        <span class="case-id">{{ c.id }}</span>
        <button type="button" class="btn small case-open-btn" :data-testid="`open-usage-${c.qcId}`" @click="openUsageCase(c.qcId)">
          打开原质控继续办理
        </button>
      </header>
      <dl class="case-grid">
        <div><dt>同一只旧瓶</dt><dd>#{{ c.solutionId }} {{ c.solutionNo }} {{ c.solutionName }}</dd></div>
        <div><dt>用液日期</dt><dd>{{ c.useDate || '未填写' }}</dd></div>
        <div><dt>读数</dt><dd :class="c.readingAccepted ? 'text-ok' : 'text-warn'">{{ c.readingAccepted ? `已接受（${c.readingAcceptedBy || '复核席'}），无需重录` : '待复核员接受' }}</dd></div>
        <div><dt>补证</dt><dd>{{ c.backfill ? `${c.backfill.id} · 实际配制 ${c.backfill.actualPrepDate} · ${c.backfill.status}` : '缺配制日期，待补录' }}</dd></div>
      </dl>
      <p class="verdict-line" :class="verdict(c).state === 'sufficient' ? 'verdict-ok' : 'verdict-bad'" data-testid="qc-case-verdict">
        {{ verdict(c).reason }}
      </p>
      <p v-if="c.status === '补证待认领'" class="claim-hint" data-testid="claim-hint">
        补证已足以证明用液当天有效，尚须由原复核席认领这份补证后交付。
      </p>
      <div class="case-actions">
        <button type="button" class="btn primary" :data-testid="`qc-open-confirm-${c.qcId}`" @click="openUsageCase(c.qcId)">
          {{ c.status === '已交付' ? '查看原质控' : '办理 / 继续原待核' }}
        </button>
      </div>
    </article>

    <UsageCaseDialog />
  </section>
</template>

<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'

import UsageCaseDialog from '@/components/UsageCaseDialog.vue'
import { highlightQcId, openUsageCase } from '@/composables/desk-dialogs'
import { useEvidence } from '@/composables/useEvidence'
import { currentVerdict, type CaseStatus, type UsageCase } from '@/domain/solution-evidence'

const STATUS_OPTIONS: CaseStatus[] = ['待核', '补证待认领', '可交付', '已交付']

const route = useRoute()
const keyword = ref('')
const statusFilter = ref<CaseStatus | ''>('')
const { cases, refresh } = useEvidence()

function badgeClass(status: CaseStatus): string {
  if (status === '可交付' || status === '已交付') return 'badge-ok'
  if (status === '补证待认领') return 'badge-warn'
  return 'badge-pending'
}

function verdict(c: UsageCase) {
  return currentVerdict(c)
}

const filteredCases = computed<UsageCase[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  return cases.value.filter((c) => {
    if (statusFilter.value && c.status !== statusFilter.value) return false
    if (!kw) return true
    return [c.id, c.qcNo, c.solutionNo, c.solutionName].join(' ').toLowerCase().includes(kw)
  })
})

const pendingCount = computed(() => cases.value.filter((c) => c.status === '待核').length)
const claimCount = computed(() => cases.value.filter((c) => c.status === '补证待认领').length)
const readyCount = computed(() => cases.value.filter((c) => c.status === '可交付').length)
const deliveredCount = computed(() => cases.value.filter((c) => c.status === '已交付').length)

function openFromQuery(): void {
  const raw = route.query.case
  const qcId = Array.isArray(raw) ? raw[0] : raw
  if (qcId && /^\d+$/.test(String(qcId))) {
    refresh()
    openUsageCase(Number(qcId))
  }
}

onMounted(openFromQuery)
watch(() => route.query.case, openFromQuery)
</script>
