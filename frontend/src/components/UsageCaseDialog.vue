<template>
  <div
    v-if="usageDialog.open && qc"
    class="dialog-backdrop"
    data-testid="usage-dialog"
    role="dialog"
    aria-modal="true"
    :aria-label="`质控用液确认 ${qcNo}`"
    @click.self="close"
  >
    <form class="dialog-card usage-card" data-testid="usage-form" @submit.prevent="submitConfirm">
      <header class="dialog-head">
        <div class="dialog-title-wrap">
          <h3>质控用液资格确认</h3>
          <p class="dialog-sub">
            质控编号 <strong data-testid="usage-qc-no">{{ qcNo }}</strong>
            · 标称值 {{ qc['标称值'] || '—' }} · 实测值 {{ qc['实测值'] || '—' }}
          </p>
        </div>
        <button type="button" class="dialog-close" data-testid="usage-close" aria-label="关闭" @click="close">×</button>
      </header>

      <!-- 事项与状态 -->
      <section class="case-status-bar" :data-status="currentCase?.status ?? '待核'">
        <span class="qual-badge" :class="statusClass" data-testid="case-status-badge">
          {{ currentCase?.status ?? '待核（尚未建立事项）' }}
        </span>
        <span v-if="currentCase" class="case-id-line" data-testid="case-id-line">
          原待核事项 {{ currentCase.id }}
        </span>
      </section>

      <!-- 读数接受事实：已接受则永久保留，不要求重录 -->
      <section class="reading-block" data-testid="reading-block">
        <template v-if="currentCase?.readingAccepted">
          <p class="reading-accepted" data-testid="reading-accepted">
            ✅ 复核员已接受本次质控读数
            <span v-if="currentCase.readingAcceptedBy">（{{ currentCase.readingAcceptedBy }}<template v-if="currentCase.readingSummary">：{{ currentCase.readingSummary }}</template>）</span>
          </p>
          <p class="muted-line">读数为已完成事实，后续补证/重试均不会要求重新录入。</p>
        </template>
        <template v-else>
          <p class="muted-line">该质控读数尚未被复核席接受。</p>
          <button type="button" class="btn" data-testid="accept-reading" @click="onAcceptReading">
            复核员接受本次质控读数
          </button>
        </template>
      </section>

      <!-- 失败原因 + 原待核位置 -->
      <div v-if="blockAlert" class="dialog-msg msg-err block-alert" role="alert" data-testid="usage-block-alert">
        <p><strong>办理失败：</strong>{{ blockAlert.reason }}</p>
        <p class="location-line">原待核位置：{{ blockAlert.locationLabel }}</p>
        <button type="button" class="btn small" data-testid="locate-original-pending" @click="locateOriginal">
          定位原质控待核事项
        </button>
      </div>

      <p v-if="successMessage" class="dialog-msg msg-ok" role="status" data-testid="usage-success">
        {{ successMessage }}
      </p>

      <!-- 用液与旧瓶选择 -->
      <section class="confirm-fields">
        <label class="dialog-field">
          <span class="dialog-field-label">当次用液对应的旧瓶（精确到瓶，不按同名顶替）</span>
          <select
            v-model="selectedSolutionId"
            class="select-input"
            data-testid="usage-solution-select"
          >
            <option value="">请选择标准溶液瓶…</option>
            <option v-for="s in solutions" :key="s.id" :value="String(s.id)">
              #{{ s.id }} · {{ s['登记编号'] || '无编号' }} · {{ s['溶液名称'] }}
              <template v-if="isMissing(s)">（缺配制日期）</template>
            </option>
          </select>
        </label>

        <label class="dialog-field">
          <span class="dialog-field-label">用液（质控）日期</span>
          <input v-model="useDate" type="date" class="date-input" data-testid="usage-use-date" />
        </label>

        <!-- 选中缺日期旧瓶时，可在同一提交里补录实际配制日期 -->
        <div v-if="selectedSolution && isMissing(selectedSolution)" class="combined-backfill" data-testid="combined-backfill-box">
          <p class="combined-title">该旧瓶缺少配制日期——配制员可在此凭原始记录一并补录：</p>
          <label class="dialog-field">
            <span class="dialog-field-label">实际配制日期 <em class="required-mark">*</em></span>
            <input
              v-model="backfillDate"
              type="date"
              class="date-input"
              data-testid="usage-backfill-date"
              :max="today"
              placeholder="原始配制日期，不是今天"
            />
          </label>
          <label class="dialog-field">
            <span class="dialog-field-label">补录说明</span>
            <input v-model="backfillNote" type="text" data-testid="usage-backfill-note" placeholder="原始配制记录依据（可留空，系统生成说明）" />
          </label>
        </div>

        <!-- 实时证据结论 -->
        <p v-if="liveVerdict" class="verdict-line" :class="liveVerdict.state === 'sufficient' ? 'verdict-ok' : 'verdict-bad'" data-testid="live-verdict">
          {{ liveVerdict.reason }}
        </p>
      </section>

      <!-- 复核席认领 / 交付 -->
      <section v-if="currentCase && currentCase.status === '补证待认领'" class="review-actions">
        <button type="button" class="btn primary" data-testid="claim-verify" @click="onClaim">
          复核员认领补证并核验用液资格
        </button>
      </section>
      <section v-if="currentCase && currentCase.status === '可交付'" class="review-actions">
        <p class="verdict-ok">补证已受理、用液资格核验通过，读数具备交付条件。</p>
        <button type="button" class="btn primary" data-testid="deliver-reading" @click="onDeliver">
          交付质控读数
        </button>
      </section>
      <section v-if="currentCase && currentCase.status === '已交付'" class="review-actions">
        <p class="verdict-ok" data-testid="delivered-banner">该质控读数已交付（{{ currentCase.deliveredBy }} · {{ formatTime(currentCase.deliveredAt) }}）。</p>
      </section>

      <!-- 经办继续原待核 -->
      <section v-if="currentCase && currentCase.status !== '已交付'" class="handler-actions">
        <input v-model="handlerNote" type="text" data-testid="handler-note" placeholder="经办备注（可选）：继续原待核的说明" />
        <button type="button" class="btn" data-testid="continue-case" @click="onContinue">
          经办继续原待核（保留已接受读数）
        </button>
      </section>

      <!-- 事件轨迹 -->
      <section v-if="currentCase && currentCase.events.length" class="event-timeline" data-testid="usage-events">
        <h4>办理轨迹</h4>
        <ol>
          <li v-for="(ev, idx) in [...currentCase.events].reverse().slice(0, 8)" :key="idx" :data-event-type="ev.type">
            <time>{{ formatTime(ev.at) }}</time>
            <span class="event-actor">{{ ev.role }}·{{ ev.actor }}</span>
            <span>{{ ev.message }}</span>
          </li>
        </ol>
      </section>

      <footer class="dialog-actions">
        <button type="button" class="btn" data-testid="usage-cancel" @click="close">关闭</button>
        <button type="submit" class="btn primary" data-testid="submit-usage-confirm" :disabled="submitting">
          {{ submitting ? '提交中…' : '提交用液确认' }}
        </button>
      </footer>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, onUnmounted, ref, watch } from 'vue'

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { todayInputValue, evaluateUseDayProof, isPrepDateMissing } from '@/domain/date-utils'
import {
  acceptReading,
  claimVerification,
  confirmUsage,
  continuePending,
  deliverReading,
  getCaseByQc,
  reconcileFromEntries,
  resolveSolutionLink,
  subscribeEvidence,
  type UsageCase,
} from '@/domain/solution-evidence'
import { closeUsageCase, locateUsageCase, usageDialog } from '@/composables/desk-dialogs'

const today = todayInputValue()

const qc = ref<EntryRow | null>(null)
const solutions = ref<EntryRow[]>([])
const currentCase = ref<UsageCase | null>(null)
const selectedSolutionId = ref('')
const useDate = ref('')
const backfillDate = ref('')
const backfillNote = ref('')
const handlerNote = ref('')
const blockAlert = ref<{ reason: string; locationLabel: string } | null>(null)
const successMessage = ref('')
const submitting = ref(false)

const qcNo = computed(() => String(qc.value?.['质控编号'] ?? usageDialog.qcId ?? ''))

const selectedSolution = computed<EntryRow | null>(
  () => solutions.value.find((s) => String(s.id) === selectedSolutionId.value) ?? null,
)

const liveVerdict = computed(() => {
  if (!selectedSolution.value || !useDate.value) return null
  const prep = backfillDate.value || String(selectedSolution.value['配制日期'] ?? '')
  return evaluateUseDayProof(prep, useDate.value)
})

const statusClass = computed(() => {
  switch (currentCase.value?.status) {
    case '可交付':
    case '已交付':
      return 'badge-ok'
    case '补证待认领':
      return 'badge-warn'
    default:
      return 'badge-pending'
  }
})

function isMissing(row: EntryRow): boolean {
  return isPrepDateMissing(row)
}

function formatTime(iso?: string): string {
  if (!iso) return ''
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const p = (n: number) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

function reloadCase(): void {
  if (usageDialog.qcId === null) return
  reconcileFromEntries()
  currentCase.value = getCaseByQc(usageDialog.qcId) ?? null
  solutions.value = listRows('solution')
}

function resetForOpen(): void {
  blockAlert.value = null
  successMessage.value = ''
  backfillDate.value = ''
  backfillNote.value = ''
  handlerNote.value = ''
  submitting.value = false
  if (usageDialog.qcId === null) {
    qc.value = null
    return
  }
  qc.value = listRows('qc').find((q) => Number(q.id) === Number(usageDialog.qcId)) ?? null
  solutions.value = listRows('solution')
  reconcileFromEntries()
  const c = getCaseByQc(usageDialog.qcId) ?? null
  currentCase.value = c
  const link = qc.value ? resolveSolutionLink(qc.value, solutions.value) : null
  selectedSolutionId.value = c ? String(c.solutionId || '') : link ? String(link.solution.id) : ''
  useDate.value = c?.useDate || link?.useDate || ''
}

watch(
  () => usageDialog.open,
  (open) => {
    if (open) {
      if (typeof window !== 'undefined') window.scrollTo(0, 0)
      resetForOpen()
    }
  },
  { immediate: true },
)

// 其他组件（补录弹窗）落盘后同步本弹窗状态
const unsubscribeEvidence = subscribeEvidence(() => {
  if (usageDialog.open) reloadCase()
})
onUnmounted(() => unsubscribeEvidence())

function close(): void {
  closeUsageCase()
}

function locateOriginal(): void {
  if (usageDialog.qcId !== null) {
    const qcId = usageDialog.qcId
    closeUsageCase()
    locateUsageCase(qcId)
  }
}

async function submitConfirm(): Promise<void> {
  if (usageDialog.qcId === null || submitting.value) return
  submitting.value = true
  blockAlert.value = null
  successMessage.value = ''
  try {
    const result = confirmUsage({
      qcId: usageDialog.qcId,
      solutionId: selectedSolutionId.value ? Number(selectedSolutionId.value) : undefined,
      useDate: useDate.value || undefined,
      actorRole: '经办',
      actorName: '经办',
      backfillActualDate: backfillDate.value || undefined,
      backfillNote: backfillNote.value || undefined,
    })
    reloadCase()
    if (!result.ok) {
      blockAlert.value = {
        reason: result.reason || result.message,
        locationLabel: result.location?.label || `质控样 #${usageDialog.qcId} 的原待核事项`,
      }
    } else {
      successMessage.value = result.message
      backfillDate.value = ''
      backfillNote.value = ''
    }
  } finally {
    submitting.value = false
  }
}

function onAcceptReading(): void {
  if (usageDialog.qcId === null) return
  const result = acceptReading(usageDialog.qcId, '复核员')
  reloadCase()
  if (!result.ok) blockAlert.value = { reason: result.message, locationLabel: '' }
}

function onClaim(): void {
  if (!currentCase.value) return
  const result = claimVerification(currentCase.value.id, '复核员')
  reloadCase()
  if (!result.ok) blockAlert.value = { reason: result.reason || result.message, locationLabel: currentCase.value.pendingLocation }
  else successMessage.value = result.message
}

function onContinue(): void {
  if (!currentCase.value) return
  const result = continuePending(currentCase.value.id, '经办', handlerNote.value)
  reloadCase()
  successMessage.value = result.message
  handlerNote.value = ''
}

function onDeliver(): void {
  if (!currentCase.value) return
  const result = deliverReading(currentCase.value.id, '复核员')
  reloadCase()
  if (!result.ok) blockAlert.value = { reason: result.message, locationLabel: currentCase.value.pendingLocation }
  else successMessage.value = result.message
}
</script>
