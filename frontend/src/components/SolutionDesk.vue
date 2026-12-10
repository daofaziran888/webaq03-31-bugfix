<template>
  <section class="evidence-desk" data-testid="solution-desk" aria-label="生产用液台">
    <header class="evidence-desk-head">
      <div>
        <h3>生产用液台 · 缺证补录与用液资格</h3>
        <p class="desk-desc">
          历史旧瓶缺少配制日期时，有效期检查不再判通过；配制员凭原始记录补录<strong>实际配制日期</strong>，
          经办可查询补证受理情况，复核员从原待核事项认领核验，同一笔质控不重复建待办。
        </p>
      </div>
      <button type="button" class="btn primary" data-testid="open-last-missing" @click="openLastMissing">
        从最后一笔缺证溶液补录
      </button>
    </header>

    <div class="evidence-toolbar">
      <input
        v-model="keyword"
        type="search"
        class="search-input"
        data-testid="evidence-query"
        placeholder="查询质控编号 / 溶液编号 / 溶液名称 / 证据编号"
        aria-label="查询补证与用液事项"
      />
      <select v-model="statusFilter" class="select-input" data-testid="evidence-status-filter" aria-label="按状态筛选">
        <option value="">全部状态</option>
        <option v-for="s in STATUS_OPTIONS" :key="s" :value="s">{{ s }}</option>
      </select>
      <span class="desk-count">待核用液 {{ cases.length }} 项 · 补录记录 {{ backfills.length }} 条</span>
    </div>

    <h4 class="desk-section-title">待核用液事项（同一笔质控唯一待办）</h4>
    <div v-if="!filteredCases.length" class="evidence-empty" data-testid="cases-empty">
      暂无关联到溶液瓶的用液待核事项。在质控样页面可对任一质控发起「用液确认」。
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
        <span class="qual-badge" :class="badgeClass(c.status)" data-testid="solution-case-badge">{{ c.status }}</span>
        <span class="case-qc">质控 {{ c.qcNo }}</span>
        <span class="case-id">{{ c.id }}</span>
      </header>
      <dl class="case-grid">
        <div><dt>旧瓶</dt><dd>#{{ c.solutionId }} {{ c.solutionNo }} {{ c.solutionName }}<span v-if="sameNameOthers(c)" class="name-warning">；另有同名新溶液 #{{ sameNameOthers(c) }}，不能替代本旧瓶</span></dd></div>
        <div><dt>用液日期</dt><dd>{{ c.useDate || '未填写' }}</dd></div>
        <div><dt>读数状态</dt><dd :class="c.readingAccepted ? 'text-ok' : 'text-warn'">{{ c.readingAccepted ? `已接受（${c.readingAcceptedBy || '复核席'}）` : '尚未接受' }}</dd></div>
        <div><dt>补证受理</dt><dd>{{ acceptanceText(c) }}</dd></div>
      </dl>
      <p v-if="verdictOf(c)" class="verdict-line" :class="verdictOf(c)!.state === 'sufficient' ? 'verdict-ok' : 'verdict-bad'" data-testid="case-verdict">
        {{ verdictOf(c)!.reason }}
      </p>
      <p v-if="c.blockReason && c.status === '待核'" class="block-reason" data-testid="case-block-reason">原因：{{ c.blockReason }}</p>
      <div class="case-actions">
        <RouterLink class="btn" :to="`/qc?case=${c.qcId}`" data-testid="goto-qc-case">打开原质控待核</RouterLink>
        <button type="button" class="btn primary" :data-testid="`solution-backfill-${c.solutionId}`" @click="openBackfill(c.solutionId, c.id)">
          配制员补录实际日期
        </button>
      </div>
    </article>

    <h4 class="desk-section-title">补录与受理记录（经办查询）</h4>
    <div class="table-scroll evidence-table-scroll">
      <table class="data-table backfill-table">
        <thead>
          <tr>
            <th>证据编号</th><th>旧瓶</th><th>实际配制日期</th><th>补录操作日</th>
            <th>补录说明 / 办理人</th><th>关联质控</th><th>受理状态</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="b in filteredBackfills" :key="b.id" :data-testid="`backfill-record-${b.id}`">
            <td>{{ b.id }}</td>
            <td>#{{ b.solutionId }} {{ b.solutionNo }} {{ b.solutionName }}</td>
            <td class="date-actual" data-testid="bf-actual-date">{{ b.actualPrepDate }}</td>
            <td>{{ b.backfilledAt }}</td>
            <td>{{ b.note }}<br /><span class="muted-line">{{ b.operatorRole }}·{{ b.operatorName }}</span></td>
            <td>{{ linkedQcLabel(b) }}</td>
            <td>
              <span class="qual-badge" :class="b.status === '已受理' ? 'badge-ok' : 'badge-warn'" :data-testid="`bf-status-${b.id}`">
                {{ b.status }}<template v-if="b.acceptedBy">（{{ b.acceptedBy }}）</template>
              </span>
            </td>
          </tr>
          <tr v-if="!filteredBackfills.length">
            <td colspan="7" class="empty-state">暂无补录记录</td>
          </tr>
        </tbody>
      </table>
    </div>

    <BackfillDialog />
  </section>
</template>

<script setup lang="ts">
import { computed, ref } from 'vue'

import BackfillDialog from '@/components/BackfillDialog.vue'
import { highlightQcId, openBackfill } from '@/composables/desk-dialogs'
import { useEvidence } from '@/composables/useEvidence'
import { listRows } from '@/data/local-store'
import { currentVerdict, lastMissingPrepSolution, type CaseStatus, type UsageCase } from '@/domain/solution-evidence'

const STATUS_OPTIONS: CaseStatus[] = ['待核', '补证待认领', '可交付', '已交付']

const keyword = ref('')
const statusFilter = ref<CaseStatus | ''>('')
const { cases, backfills, refresh } = useEvidence()

function openLastMissing(): void {
  const target = lastMissingPrepSolution()
  if (!target) {
    // 没有缺证行时仍然打开一个空补录弹窗没有意义；刷新面板即可
    refresh()
    return
  }
  openBackfill(Number(target.id))
}

const filteredCases = computed<UsageCase[]>(() => {
  const kw = keyword.value.trim().toLowerCase()
  return cases.value.filter((c) => {
    if (statusFilter.value && c.status !== statusFilter.value) return false
    if (!kw) return true
    const hay = [c.id, c.qcNo, c.solutionNo, c.solutionName, c.blockReason ?? ''].join(' ').toLowerCase()
    return hay.includes(kw)
  })
})

const filteredBackfills = computed(() => {
  const kw = keyword.value.trim().toLowerCase()
  return backfills.value.filter((b) => {
    if (!kw) return true
    const linkedQcs = cases.value.filter((c) => c.backfillId === b.id)
    const qcHay = linkedQcs.map((c) => `${c.qcNo} ${c.qcId}`).join(' ')
    return [b.id, b.solutionNo, b.solutionName, b.actualPrepDate, b.note, b.operatorName, b.qcId ? String(b.qcId) : '', qcHay]
      .join(' ')
      .toLowerCase()
      .includes(kw)
  })
})

function linkedQcLabel(b: { id: string; qcId?: number }): string {
  const linked = cases.value.filter((c) => c.backfillId === b.id)
  if (linked.length) return linked.map((c) => c.qcNo).join('、')
  return b.qcId ? `QC #${b.qcId}` : '待关联'
}

function badgeClass(status: CaseStatus): string {
  if (status === '可交付' || status === '已交付') return 'badge-ok'
  if (status === '补证待认领') return 'badge-warn'
  return 'badge-pending'
}

function acceptanceText(c: UsageCase): string {
  if (!c.backfill) return '尚无补录记录（需核对溶液原始配制日期与用液日期）'
  if (c.backfill.status === '已受理') {
    return `已受理（${c.backfill.acceptedBy ?? '复核席'}），证据结论：${currentVerdict(c).reason}`
  }
  return `已提交，待原复核席认领（${c.backfill.id}）`
}

function verdictOf(c: UsageCase) {
  return currentVerdict(c)
}

/** 同名但不同 id 的新溶液（用于提示「新补入的同名溶液不能解决旧瓶历史用途」）。 */
function sameNameOthers(c: UsageCase): string {
  const sameName = listRows('solution').filter(
    (s) => String(s['溶液名称'] ?? '') === c.solutionName && Number(s.id) !== c.solutionId,
  )
  return sameName.map((s) => `#${s.id}`).join('、')
}
</script>
