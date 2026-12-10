<template>
  <div
    v-if="backfillDialog.open && solution"
    class="dialog-backdrop"
    data-testid="backfill-dialog"
    role="dialog"
    aria-modal="true"
    aria-label="补录配制日期"
    @click.self="close"
  >
    <form class="dialog-card backfill-card" data-testid="backfill-form" @submit.prevent="submit">
      <header class="dialog-head">
        <div class="dialog-title-wrap">
          <h3>补录配制日期</h3>
          <p class="dialog-sub">
            {{ solution['溶液名称'] || `溶液#${solution.id}` }}
            · 登记编号 {{ solution['登记编号'] || '—' }}
            · 旧瓶 #{{ solution.id }}
          </p>
        </div>
        <button type="button" class="dialog-close" data-testid="backfill-close" aria-label="关闭补录" @click="close">
          ×
        </button>
      </header>

      <div class="evidence-warning" data-testid="backfill-warning">
        <strong>证据不全：</strong>
        该历史存量溶液缺少可识别的配制日期，不能证明质控用液当天在 {{ validityDays }} 天有效期内。
        请凭<strong>原始配制记录</strong>填写该旧瓶的<em>实际配制日期</em>；补录操作当天
        （{{ today }}）仅作为补录日期留痕，<strong>不是新的配制日期</strong>。
      </div>

      <label class="dialog-field">
        <span class="dialog-field-label">
          实际配制日期 <em class="required-mark">*</em>
          <small>（原始记录上的真实配制日，可早于今天）</small>
        </span>
        <input
          v-model="actualDate"
          type="date"
          class="date-input"
          data-testid="backfill-actual-date"
          aria-label="实际配制日期"
          :max="today"
          required
        />
      </label>

      <label class="dialog-field">
        <span class="dialog-field-label">补录说明（原始记录依据）</span>
        <textarea
          v-model="note"
          rows="3"
          data-testid="backfill-note"
          placeholder="例如：依据 2026 年原始配制记录本第 12 页补录，配制人签字记录可查。"
        ></textarea>
      </label>

      <dl class="backfill-meta">
        <div><dt>补录操作日期</dt><dd data-testid="backfill-operation-date">{{ today }}（系统自动记录）</dd></div>
        <div><dt>办理席位</dt><dd>{{ roleLabel }}（留痕）</dd></div>
        <div v-if="linkedCase"><dt>关联原待核</dt><dd>{{ linkedCase.qcNo }} · {{ linkedCase.id }}</dd></div>
      </dl>

      <p
        v-if="message"
        class="dialog-msg"
        :class="ok ? 'msg-ok' : 'msg-err'"
        role="alert"
        data-testid="backfill-message"
      >
        {{ message }}
      </p>

      <footer class="dialog-actions">
        <button type="button" class="btn" data-testid="backfill-cancel" @click="close">
          {{ done ? '关闭' : '取消' }}
        </button>
        <button
          v-if="!done"
          type="submit"
          class="btn primary"
          data-testid="submit-backfill"
          :disabled="submitting"
        >
          {{ submitting ? '提交中…' : '提交补录' }}
        </button>
        <button v-else type="button" class="btn primary" data-testid="backfill-done" @click="close">
          完成
        </button>
      </footer>
    </form>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'

import { listRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { SOLUTION_VALIDITY_DAYS, todayInputValue } from '@/domain/date-utils'
import { getCaseByQc, submitBackfill } from '@/domain/solution-evidence'
import { backfillDialog, closeBackfill } from '@/composables/desk-dialogs'
import { currentRole, roleOption } from '@/composables/useRole'

const validityDays = SOLUTION_VALIDITY_DAYS
const today = todayInputValue()

const solution = ref<EntryRow | null>(null)
const actualDate = ref('')
const note = ref('')
const message = ref('')
const ok = ref(false)
const submitting = ref(false)
const done = ref(false)

const roleLabel = computed(() => roleOption(currentRole.value).actor)

const linkedCase = computed(() => {
  if (!backfillDialog.caseId) return null
  // caseId 形如 USAGE-QC-<qcId>
  const qcId = Number(String(backfillDialog.caseId).replace('USAGE-QC-', ''))
  return getCaseByQc(qcId) ?? null
})

function resetForm(): void {
  actualDate.value = ''
  note.value = ''
  message.value = ''
  ok.value = false
  done.value = false
  submitting.value = false
  if (backfillDialog.solutionId !== null) {
    solution.value = listRows('solution').find((r) => Number(r.id) === backfillDialog.solutionId) ?? null
  } else {
    solution.value = null
  }
  void nextTick(() => {
    const input = document.querySelector<HTMLInputElement>('[data-testid="backfill-actual-date"]')
    input?.focus()
  })
}

watch(
  () => [backfillDialog.open, backfillDialog.solutionId, backfillDialog.caseId],
  () => {
    if (backfillDialog.open) {
      if (typeof window !== 'undefined') window.scrollTo(0, 0)
      resetForm()
    }
  },
  { immediate: true },
)

function close(): void {
  closeBackfill()
}

async function submit(): Promise<void> {
  if (!solution.value || submitting.value) return
  if (!actualDate.value) {
    message.value = '请填写原始记录上的实际配制日期。'
    ok.value = false
    return
  }
  submitting.value = true
  message.value = ''
  try {
    const result = submitBackfill({
      solutionId: Number(solution.value.id),
      actualPrepDate: actualDate.value,
      note: note.value,
      actorRole: roleLabel.value,
      actorName: roleLabel.value,
      qcId: linkedCase.value?.qcId,
      useDate: linkedCase.value?.useDate || undefined,
    })
    ok.value = result.ok
    message.value = result.message
    if (result.ok) {
      done.value = true
    }
  } catch (error) {
    ok.value = false
    message.value = error instanceof Error ? error.message : '补录提交失败'
  } finally {
    submitting.value = false
  }
}
</script>
