import { reactive, ref } from 'vue'

/**
 * 跨组件共享的弹窗开关状态。
 * WorkbenchView 表格里的行内按钮与各业务面板都通过这里打开同一个弹窗，
 * 保证「从最后一笔缺证溶液打开补录」「打开原质控待核」只有一个实例。
 */

export const backfillDialog = reactive<{
  open: boolean
  solutionId: number | null
  /** 从某笔用例发起时携带的用例 id（USAGE-QC-*） */
  caseId: string | null
}>({ open: false, solutionId: null, caseId: null })

export function openBackfill(solutionId: number, caseId: string | null = null): void {
  backfillDialog.solutionId = Number(solutionId)
  backfillDialog.caseId = caseId
  backfillDialog.open = true
  // 从 340 行长表末尾打开时，把页面带回页首，确保弹窗主按钮在页首 1200px 以内
  if (typeof window !== 'undefined') window.scrollTo(0, 0)
}

export function closeBackfill(): void {
  backfillDialog.open = false
}

export const usageDialog = reactive<{ open: boolean; qcId: number | null }>({
  open: false,
  qcId: null,
})

export function openUsageCase(qcId: number): void {
  usageDialog.qcId = Number(qcId)
  usageDialog.open = true
  if (typeof window !== 'undefined') window.scrollTo(0, 0)
}

export function closeUsageCase(): void {
  usageDialog.open = false
}

/** 需要在列表中高亮并滚动定位的用例 qcId（失败后「定位原待核」）。 */
export const highlightQcId = ref<number | null>(null)

export function locateUsageCase(qcId: number): void {
  highlightQcId.value = Number(qcId)
  if (typeof window !== 'undefined') {
    const el = document.querySelector(`[data-testid="usage-case-card-${qcId}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    window.setTimeout(() => {
      if (highlightQcId.value === Number(qcId)) highlightQcId.value = null
    }, 2400)
  }
}
