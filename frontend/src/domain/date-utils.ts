/**
 * 日期解析与「用液当天是否在有效期内」判定。
 *
 * 业务口径（与 cross-module 中 90 天有效期规则一致）：
 * 标准溶液自实际配制日起 90 天内有效；判定对象是「某次质控用液的当天」，
 * 而不是检查执行的今天——历史旧瓶补录出真实配制日后，只要
 * 用液日期落在 [配制日期, 配制日期 + 90 天] 区间，即足以证明当次用液合格。
 */

export const SOLUTION_VALIDITY_DAYS = 90

/** 解析 "2026-09-01" / "2026/9/1" / ISO 字符串为本地零点 Date；无法解析返回 null。 */
export function parseDateValue(value: unknown): Date | null {
  if (value === null || value === undefined) return null
  const raw = String(value).trim()
  if (!raw) return null
  const match = raw.match(/^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?$/)
  if (match) {
    const d = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    return Number.isNaN(d.getTime()) ? null : d
  }
  const d = new Date(raw)
  return Number.isNaN(d.getTime()) ? null : d
}

/** 格式化为 <input type="date"> 需要的 YYYY-MM-DD（本地时区）。 */
export function toDateInputValue(date: Date): string {
  const y = date.getFullYear()
  const m = String(date.getMonth() + 1).padStart(2, '0')
  const d = String(date.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

/** 今天的 YYYY-MM-DD（补录操作日，不等于实际配制日）。 */
export function todayInputValue(now: Date = new Date()): string {
  return toDateInputValue(now)
}

/** 两个日期之间的整天差：b - a（按本地零点计算）。 */
export function wholeDaysBetween(a: Date, b: Date): number {
  const dayMs = 24 * 60 * 60 * 1000
  const startA = new Date(a.getFullYear(), a.getMonth(), a.getDate()).getTime()
  const startB = new Date(b.getFullYear(), b.getMonth(), b.getDate()).getTime()
  return Math.round((startB - startA) / dayMs)
}

export type ProofState =
  | 'sufficient' // 配制日齐全，且用液当天在 90 天有效期内
  | 'missing-prep' // 缺实际配制日期（或格式无法识别）——历史存量不能证明有效
  | 'missing-use-date' // 有用液日期才能判定；缺少用液日期
  | 'future-prep' // 配制日期晚于用液日期，不可能
  | 'expired' // 用液当天距配制日超过 90 天

export interface ValidityVerdict {
  state: ProofState
  /** 用液日 - 配制日 的天数；无法计算时为 null */
  days: number | null
  windowDays: number
  /** 面向经办/复核的人类可读结论 */
  reason: string
}

/**
 * 判定某只溶液在某次用液当天能否证明有效。
 * @param prepRaw 溶液上的实际配制日期（可能为空串/缺失）
 * @param useRaw  当次质控用液日期（可能缺失）
 * @param windowDays 有效期天数，默认 90
 */
export function evaluateUseDayProof(
  prepRaw: string | undefined | null,
  useRaw: string | undefined | null,
  windowDays: number = SOLUTION_VALIDITY_DAYS,
): ValidityVerdict {
  const prep = parseDateValue(prepRaw)
  const prepText = String(prepRaw ?? '').trim()
  if (!prep || !prepText) {
    return {
      state: 'missing-prep',
      days: null,
      windowDays,
      reason: '旧瓶缺少可识别的实际配制日期，无法证明用液当天处于 90 天有效期内（证据不全）',
    }
  }
  const use = parseDateValue(useRaw)
  const useText = String(useRaw ?? '').trim()
  if (!use || !useText) {
    return {
      state: 'missing-use-date',
      days: null,
      windowDays,
      reason: '缺少当次用液日期，无法把配制日期与用液当天比对',
    }
  }
  const days = wholeDaysBetween(prep, use)
  if (days < 0) {
    return {
      state: 'future-prep',
      days,
      windowDays,
      reason: `实际配制日期 ${toDateInputValue(prep)} 晚于用液日期 ${toDateInputValue(use)}，时间顺序不成立`,
    }
  }
  if (days > windowDays) {
    return {
      state: 'expired',
      days,
      windowDays,
      reason: `实际配制日期 ${toDateInputValue(prep)} 距用液日期 ${toDateInputValue(use)} 为 ${days} 天，超过 ${windowDays} 天有效期，不能证明用液当天有效`,
    }
  }
  return {
    state: 'sufficient',
    days,
    windowDays,
    reason: `实际配制日期 ${toDateInputValue(prep)}，距用液日期 ${toDateInputValue(use)} ${days} 天（≤${windowDays} 天），足以证明用液当天有效`,
  }
}

/** 该溶液行是否缺配制日期（空值或无法解析）。 */
export function isPrepDateMissing(row: Record<string, unknown> | undefined | null): boolean {
  if (!row) return true
  const raw = row['配制日期']
  return !parseDateValue(raw)
}
