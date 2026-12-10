import { onMounted, onUnmounted, ref } from 'vue'

import {
  listBackfills,
  listCases,
  reconcileFromEntries,
  subscribeEvidence,
  type BackfillRecord,
  type UsageCase,
} from '@/domain/solution-evidence'

/** 订阅用液资格证据状态；任何办理动作落盘后自动刷新。 */
export function useEvidence() {
  const cases = ref<UsageCase[]>([])
  const backfills = ref<BackfillRecord[]>([])

  function refresh(): void {
    reconcileFromEntries()
    cases.value = listCases()
    backfills.value = listBackfills()
  }

  let unsubscribe: (() => void) | null = null
  function onEntriesChanged(): void {
    refresh()
  }

  onMounted(() => {
    refresh()
    unsubscribe = subscribeEvidence(refresh)
    window.addEventListener('lab:entries-changed', onEntriesChanged)
  })
  onUnmounted(() => {
    unsubscribe?.()
    window.removeEventListener('lab:entries-changed', onEntriesChanged)
  })

  return { cases, backfills, refresh }
}
