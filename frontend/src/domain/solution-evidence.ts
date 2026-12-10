/**
 * 标准溶液缺配制日期 → 质控用液资格核验 领域服务
 *
 * 业务主线（SOL-1）：
 * - 历史存量旧瓶没有配制日期时，浓度有效期检查不得判「全部通过」；
 * - 已经做过的质控读数是既成事实，必须保留并留给经办/原复核席办理；
 * - 配制员只能针对「同一只旧瓶」（solution row id）凭原始记录补录**实际配制日期**，
 *   补录操作当天单独留痕，不能冒充新配制日期；
 * - 新登记的同名溶液是另一只瓶，不能顶替旧瓶的历史用途；
 * - 同一笔质控只允许存在一个用液待核事项（按 qcId 幂等），重复打开复核不产生重复待办；
 * - 补录与用液确认可在一次提交中完成；中断重试时已完成的读数接受/补录不得丢失。
 *
 * 状态机（UsageCase.status）：
 *   待核 → 补证待认领 → 可交付 → 已交付
 *             ↓ 证据仍不足
 *           待核（保留已接受读数，经办可继续原待核）
 */

import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import {
  evaluateUseDayProof,
  isPrepDateMissing,
  parseDateValue,
  todayInputValue,
  type ValidityVerdict,
} from './date-utils'

export const EVIDENCE_STORAGE_KEY = 'lab-analysis-desk:solution-usage-v1'

export type CaseStatus = '待核' | '补证待认领' | '可交付' | '已交付'
export type BackfillStatus = '待认领' | '已受理' | '已驳回'
export type ActorRole = '经办' | '配制员' | '复核员'

export interface BackfillRecord {
  /** BF-<solutionId>-<revision> */
  id: string
  solutionId: number
  solutionNo: string
  solutionName: string
  /** 配制员凭原始记录确认的真实配制日期 YYYY-MM-DD */
  actualPrepDate: string
  /** 补录操作当天 YYYY-MM-DD（不是配制日期） */
  backfilledAt: string
  backfilledAtIso: string
  note: string
  operatorRole: ActorRole | string
  operatorName: string
  revision: number
  status: BackfillStatus
  acceptedBy?: string
  acceptedAt?: string
  acceptedNote?: string
  /** 提交时关联的质控（可为空：配制员先补录，质控待核随后关联） */
  qcId?: number
  useDate?: string
  /** 提交时按用液日算出的证据结论快照 */
  verdict?: ValidityVerdict
}

export interface UsageEvent {
  at: string
  actor: string
  role: string
  type:
    | 'case-created'
    | 'confirm-blocked'
    | 'usage-confirmed'
    | 'reading-accepted'
    | 'backfill-submitted'
    | 'claim-accepted'
    | 'claim-rejected'
    | 'handler-continue'
    | 'delivered'
    | 'relinked'
  message: string
}

export interface UsageCase {
  /** USAGE-QC-<qcId>：同一笔质控的唯一待办键 */
  id: string
  qcId: number
  qcNo: string
  /** 精确绑定的旧瓶 solution row id —— 绝不按名称匹配顶替 */
  solutionId: number
  solutionName: string
  solutionNo: string
  /** 当次质控用液日期 YYYY-MM-DD */
  useDate: string
  /** 复核员是否已接受本次质控读数（只允许 false→true，永不被后续流程清空） */
  readingAccepted: boolean
  readingAcceptedAt?: string
  readingAcceptedBy?: string
  readingSummary?: string
  status: CaseStatus
  backfillId?: string
  backfill?: BackfillRecord | null
  claimBy?: string
  claimAt?: string
  deliveredAt?: string
  deliveredBy?: string
  /** 最近一次证据不全的原因（失败时让经办知道原因） */
  blockReason?: string
  /** 原待核位置的人类可读描述 */
  pendingLocation: string
  handlerNote?: string
  lastConfirmFingerprint?: string
  createdAt: string
  updatedAt: string
  events: UsageEvent[]
}

interface EvidenceState {
  version: 1
  cases: UsageCase[]
  backfills: BackfillRecord[]
}

export interface ActionOutcome {
  ok: boolean
  message: string
  reason?: string
  case?: UsageCase
  backfill?: BackfillRecord
  location?: { path: string; qcId: number; caseId: string; label: string }
}

// ---------------------------------------------------------------
// 持久化（独立 localStorage 键；条目本身仍在 lab-analysis-desk:entries）
// ---------------------------------------------------------------

let cache: EvidenceState | null = null
const listeners = new Set<() => void>()

function emptyState(): EvidenceState {
  return { version: 1, cases: [], backfills: [] }
}

export function resetEvidenceState(): void {
  cache = emptyState()
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.removeItem(EVIDENCE_STORAGE_KEY)
  }
  emitChange()
}

export function loadEvidence(): EvidenceState {
  if (cache) return cache
  if (typeof window === 'undefined' || !window.localStorage) {
    cache = emptyState()
    return cache
  }
  try {
    const raw = window.localStorage.getItem(EVIDENCE_STORAGE_KEY)
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<EvidenceState>
      if (parsed && Array.isArray(parsed.cases) && Array.isArray(parsed.backfills)) {
        cache = { version: 1, cases: parsed.cases, backfills: parsed.backfills }
        return cache
      }
    }
  } catch {
    // 损坏时从空状态开始，不影响条目数据
  }
  cache = emptyState()
  return cache
}

function persist(): void {
  const state = loadEvidence()
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(state))
  }
  emitChange()
}

function emitChange(): void {
  for (const fn of listeners) {
    try {
      fn()
    } catch {
      // 订阅方异常不影响落盘
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('lab:solution-evidence-changed'))
  }
}

export function subscribeEvidence(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

export function listCases(): UsageCase[] {
  return [...loadEvidence().cases].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

export function listBackfills(): BackfillRecord[] {
  return [...loadEvidence().backfills].sort((a, b) => b.backfilledAtIso.localeCompare(a.backfilledAtIso))
}

export function getCaseByQc(qcId: number): UsageCase | undefined {
  return loadEvidence().cases.find((c) => c.qcId === Number(qcId))
}

export function caseIdForQc(qcId: number | string): string {
  return `USAGE-QC-${qcId}`
}

// ---------------------------------------------------------------
// 数据关联：质控记录 → 同一只旧瓶
// ---------------------------------------------------------------

const QC_SOLUTION_ID_KEYS = [
  '溶液ID', 'solutionId', 'solution_id', '关联溶液ID', '所用溶液ID',
  '溶液id', '关联溶液id', '旧瓶ID', '瓶ID',
]
const QC_SOLUTION_NO_KEYS = [
  '溶液编号', '标准溶液编号', '溶液登记编号', '所用溶液编号', '溶液登记号',
  '瓶号', '溶液瓶号', '旧瓶编号', '批号信息', '批号',
]
const QC_SOLUTION_NAME_KEYS = ['所用溶液', '标准溶液', '溶液名称', '溶液名', '旧瓶名称']
const QC_USE_DATE_KEYS = [
  '质控日期', '用液日期', '使用日期', '检测日期', '分析日期', '试验日期', '采样日期', '用液时间', '日期',
]
const SOLUTION_EXTRA_NO_KEYS = ['登记编号', '瓶号', '溶液编号', '登记号', '旧瓶编号']

function scalar(row: EntryRow | undefined, key: string): string {
  if (!row) return ''
  const v = row[key]
  return v === undefined || v === null ? '' : String(v).trim()
}

function pickKey(row: EntryRow, keys: string[]): string {
  for (const key of keys) {
    const v = scalar(row, key)
    if (v) return v
  }
  return ''
}

export function pickUseDate(qc: EntryRow): string {
  const direct = pickKey(qc, QC_USE_DATE_KEYS)
  if (direct) return direct
  // 兜底：任意键名含「日期」且值可解析
  for (const [key, value] of Object.entries(qc)) {
    if (key.includes('日期') && parseDateValue(value)) return String(value).trim()
  }
  return ''
}

export interface ResolvedSolutionLink {
  solution: EntryRow
  useDate: string
  matchedBy: string
}

function matchSolutionByValue(value: string, solutions: EntryRow[]): EntryRow | undefined {
  if (!value) return undefined
  const v = value.trim()
  // 1. row id 精确
  const byId = solutions.find((s) => String(s.id) === v)
  if (byId) return byId
  // 2. 登记编号 / 瓶号等编号字段精确
  const byNo = solutions.find((s) => SOLUTION_EXTRA_NO_KEYS.some((k) => scalar(s, k) === v))
  if (byNo) return byNo
  // 3. 溶液名称精确
  const byNameExact = solutions.filter((s) => scalar(s, '溶液名称') === v)
  if (byNameExact.length === 1) return byNameExact[0]
  if (byNameExact.length > 1) {
    // 同名多瓶时优先缺日期的历史旧瓶（本任务场景），但后续绑定以 id 固化
    return byNameExact.find((s) => isPrepDateMissing(s)) ?? byNameExact[0]
  }
  // 4. 名称包含 / 编号包含的宽松匹配（仅唯一命中时采用）
  const fuzzy = solutions.filter(
    (s) => scalar(s, '溶液名称').includes(v) || v.includes(scalar(s, '溶液名称')) && scalar(s, '溶液名称'),
  )
  if (fuzzy.length === 1) return fuzzy[0]
  return undefined
}

/**
 * 解析质控记录实际使用的那只溶液瓶。
 * 优先级：显式 id 字段 → 编号/瓶号 → 名称 → 任意含「溶液/瓶」字段扫描。
 * 注意：一旦用例建立，绑定的 solutionId 会被固化（sticky），同名新溶液永不顶替。
 */
export function resolveSolutionLink(qc: EntryRow, solutions: EntryRow[]): ResolvedSolutionLink | null {
  const useDate = pickUseDate(qc)

  for (const key of QC_SOLUTION_ID_KEYS) {
    const value = scalar(qc, key)
    if (!value) continue
    const found = matchSolutionByValue(value, solutions)
    if (found) return { solution: found, useDate, matchedBy: key }
  }
  for (const key of QC_SOLUTION_NO_KEYS) {
    const value = scalar(qc, key)
    if (!value) continue
    const found = matchSolutionByValue(value, solutions)
    if (found) return { solution: found, useDate, matchedBy: key }
  }
  for (const key of QC_SOLUTION_NAME_KEYS) {
    const value = scalar(qc, key)
    if (!value) continue
    const found = matchSolutionByValue(value, solutions)
    if (found) return { solution: found, useDate, matchedBy: key }
  }
  // 任意键名含「溶液」或「瓶」的字段值
  for (const [key, valueRaw] of Object.entries(qc)) {
    if (!(key.includes('溶液') || key.includes('瓶'))) continue
    const value = String(valueRaw ?? '').trim()
    if (!value || value === key) continue
    const found = matchSolutionByValue(value, solutions)
    if (found) return { solution: found, useDate, matchedBy: key }
  }
  return null
}

/** 从结果复核记录 / 质控行内字段识别「读数已被复核员接受」这一既成事实。 */
export function detectReadingAcceptance(
  qc: EntryRow,
  reviews: EntryRow[],
): { accepted: boolean; by?: string; at?: string; summary?: string } {
  const inlineKeys = ['读数状态', '质控结论', '复核状态', '读数接受', '质控判定']
  for (const key of inlineKeys) {
    const v = scalar(qc, key)
    if (v && /已接受|接受读数|读数合格|合格|通过/.test(v)) {
      return { accepted: true, by: scalar(qc, '复核人') || '复核员', summary: v }
    }
  }
  const qcNo = scalar(qc, '质控编号')
  const linked = reviews.filter(
    (r) => scalar(r, '分析编号') === qcNo || scalar(r, '分析编号') === String(qc.id),
  )
  for (const r of linked) {
    const conclusion = scalar(r, '复核结论')
    const status = scalar(r, 'status')
    if (status === '已确认' || /接受|合格|通过|无误|符合/.test(conclusion)) {
      return {
        accepted: true,
        by: scalar(r, '复核人') || '原复核席',
        at: scalar(r, '复核日期') || undefined,
        summary: conclusion || '复核记录已确认该质控读数',
      }
    }
  }
  return { accepted: false }
}

// ---------------------------------------------------------------
// 用例构造与事件
// ---------------------------------------------------------------

function nowIso(): string {
  return new Date().toISOString()
}

function nowDate(): string {
  return todayInputValue()
}

function makeEvent(
  type: UsageEvent['type'],
  message: string,
  actor = '系统',
  role: ActorRole | string = '系统',
): UsageEvent {
  return { at: nowIso(), actor, role, type, message }
}

function pendingLocationLabel(qc: EntryRow, qcIndex: number): string {
  const qcNo = scalar(qc, '质控编号') || `#${qc.id}`
  return `质控样「${qcNo}」（质控清单第 ${qcIndex + 1} 行，/qc 原待核事项 ${caseIdForQc(qc.id)}）`
}

function createCaseFromQc(qc: EntryRow, link: ResolvedSolutionLink, qcIndex: number): UsageCase {
  const ts = nowIso()
  const qcNo = scalar(qc, '质控编号') || `QC-${qc.id}`
  return {
    id: caseIdForQc(qc.id),
    qcId: Number(qc.id),
    qcNo,
    solutionId: Number(link.solution.id),
    solutionName: scalar(link.solution, '溶液名称') || `溶液#${link.solution.id}`,
    solutionNo: scalar(link.solution, '登记编号'),
    useDate: link.useDate,
    readingAccepted: false,
    status: '待核',
    backfill: null,
    pendingLocation: pendingLocationLabel(qc, qcIndex),
    createdAt: ts,
    updatedAt: ts,
    events: [
      makeEvent(
        'case-created',
        `建立用液资格待核事项：${pendingLocationLabel(qc, qcIndex)}；绑定旧瓶 #${link.solution.id}「${scalar(link.solution, '溶液名称')}」`,
        '系统',
      ),
    ],
  }
}

function latestBackfillForSolution(state: EvidenceState, solutionId: number): BackfillRecord | undefined {
  return state.backfills
    .filter((b) => b.solutionId === Number(solutionId))
    .sort((a, b) => b.revision - a.revision || b.backfilledAtIso.localeCompare(a.backfilledAtIso))[0]
}

/**
 * 从 localStorage 中的条目数据对账出用例。
 * 只做「发现 + 补全」，绝不覆盖已经流转的工作流状态、读数接受与认领/交付结果。
 * 重复调用安全：同一笔质控始终只有一个用例。
 */
export function reconcileFromEntries(): EvidenceState {
  const state = loadEvidence()
  const solutions = listRows('solution')
  const qcs = listRows('qc')
  const reviews = listRows('review')
  let changed = false

  qcs.forEach((qc, qcIndex) => {
    const id = caseIdForQc(Number(qc.id))
    let c = state.cases.find((item) => item.id === id)

    let link: ResolvedSolutionLink | null = null
    if (c) {
      // 绑定固化：优先继续使用既有 solutionId 指向的旧瓶
      const bound = solutions.find((s) => Number(s.id) === c!.solutionId)
      if (bound) {
        link = { solution: bound, useDate: c.useDate || pickUseDate(qc), matchedBy: 'sticky' }
      } else {
        link = resolveSolutionLink(qc, solutions)
        if (link) {
          c.solutionId = Number(link.solution.id)
          changed = true
        }
      }
    } else {
      link = resolveSolutionLink(qc, solutions)
    }
    if (!link) return

    if (!c) {
      c = createCaseFromQc(qc, link, qcIndex)
      state.cases.push(c)
      changed = true
    }

    // 快照字段跟随条目刷新
    const qcNo = scalar(qc, '质控编号')
    if (qcNo && c.qcNo !== qcNo) {
      c.qcNo = qcNo
      changed = true
    }
    const solName = scalar(link.solution, '溶液名称')
    const solNo = scalar(link.solution, '登记编号')
    if (solName && c.solutionName !== solName) {
      c.solutionName = solName
      changed = true
    }
    if (solNo && c.solutionNo !== solNo) {
      c.solutionNo = solNo
      changed = true
    }
    const discoveredUseDate = c.useDate || pickUseDate(qc)
    if (discoveredUseDate && c.useDate !== discoveredUseDate) {
      c.useDate = discoveredUseDate
      changed = true
    }
    const location = pendingLocationLabel(qc, qcIndex)
    if (c.pendingLocation !== location) {
      c.pendingLocation = location
      changed = true
    }

    // 读数接受事实只增不减
    const reading = detectReadingAcceptance(qc, reviews)
    if (reading.accepted && !c.readingAccepted) {
      c.readingAccepted = true
      c.readingAcceptedAt = reading.at || nowIso()
      c.readingAcceptedBy = reading.by
      c.readingSummary = reading.summary
      c.events.push(
        makeEvent(
          'reading-accepted',
          `复核席已接受质控读数（${reading.by ?? '原复核席'}）：${reading.summary ?? '读数合格'}。读数保留，仅剩用液资格待核。`,
          reading.by ?? '复核员',
          '复核员',
        ),
      )
      changed = true
    }

    // 挂上该旧瓶最新补录（始终引用 state.backfills 中的规范记录，避免 JSON 重载后两份对象脱节）
    const bf = latestBackfillForSolution(state, c.solutionId)
    if (bf) {
      if (c.backfillId !== bf.id) {
        c.backfillId = bf.id
        c.events.push(
          makeEvent(
            'backfill-submitted',
            `配制员补录已关联本笔用液：证据 ${bf.id}，实际配制日期 ${bf.actualPrepDate}（补录操作日 ${bf.backfilledAt}）。`,
            bf.operatorName || bf.operatorRole,
            bf.operatorRole,
          ),
        )
        changed = true
      }
      c.backfill = bf
    }
  })

  if (changed) {
    commitReconciledState(state)
  }
  return state
}

// reconcile 内部落盘（复用同一缓存并广播订阅方）
function commitReconciledState(state: EvidenceState): void {
  cache = state
  if (typeof window !== 'undefined' && window.localStorage) {
    window.localStorage.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(state))
  }
  emitChange()
}

// ---------------------------------------------------------------
// 条目写入：补录实际配制日期到旧瓶行
// ---------------------------------------------------------------

function writeSolutionPrep(solutionId: number, patch: Record<string, string>): EntryRow | null {
  const rows = listRows('solution')
  const index = rows.findIndex((r) => Number(r.id) === Number(solutionId))
  if (index < 0) return null
  const updated: EntryRow = { ...rows[index], ...patch }
  const next = [...rows]
  next[index] = updated
  // 注意：不在此处同步广播条目变更——调用方（applyBackfill）可能仍在事务中途，
  // 否则会触发对账重入并重复登记事件。证据状态落盘后的 emitChange 会驱动界面刷新。
  saveRows('solution', next)
  return updated
}

function defaultNote(operator: string): string {
  return `配制员${operator ? `（${operator}）` : ''}凭原始配制记录补录实际配制日期，补录操作当日不是配制日期。`
}

interface ApplyBackfillArgs {
  solutionId: number
  actualPrepDate: string
  note?: string
  actorRole?: ActorRole | string
  actorName?: string
  qcId?: number
  useDate?: string
}

/** 在给定 state 上应用补录（供独立补录与「补录+用液确认」合并提交复用）。 */
function applyBackfill(state: EvidenceState, args: ApplyBackfillArgs): { bf: BackfillRecord; row: EntryRow } {
  const solution = listRows('solution').find((s) => Number(s.id) === Number(args.solutionId))
  if (!solution) throw new Error(`没有找到编号为 ${args.solutionId} 的标准溶液旧瓶`)

  const actual = parseDateValue(args.actualPrepDate)
  if (!actual) throw new Error('实际配制日期格式不正确，请填写真实的配制日期（YYYY-MM-DD）')
  const today = parseDateValue(nowDate())!
  if (actual.getTime() > today.getTime()) {
    throw new Error('实际配制日期不能晚于补录操作当天；补录填写的是原始配制日期，不是今天')
  }

  const actorRole = args.actorRole || '配制员'
  const actorName = args.actorName || String(actorRole)
  const note = args.note?.trim() || defaultNote(actorName)
  const todayStr = nowDate()
  const iso = nowIso()

  // 幂等：同一旧瓶、同一实际日期、同一说明且尚未被受理的最新补录视为重试，不重复建记录
  const existing = latestBackfillForSolution(state, Number(args.solutionId))
  if (
    existing &&
    existing.actualPrepDate === args.actualPrepDate.trim() &&
    existing.note === note &&
    existing.status === '待认领'
  ) {
    const row = writeSolutionPrep(Number(args.solutionId), {
      配制日期: existing.actualPrepDate,
      实际配制日期: existing.actualPrepDate,
      补录日期: existing.backfilledAt,
      补录操作日期: existing.backfilledAt,
      补录说明: existing.note,
      补录人: existing.operatorName,
      证据状态: '已补录待认领',
    })!
    if (args.qcId && !existing.qcId) existing.qcId = args.qcId
    if (args.useDate && !existing.useDate) existing.useDate = args.useDate
    return { bf: existing, row }
  }

  const revision = state.backfills.filter((b) => b.solutionId === Number(args.solutionId)).length + 1
  const bf: BackfillRecord = {
    id: `BF-${args.solutionId}-${String(revision).padStart(3, '0')}`,
    solutionId: Number(args.solutionId),
    solutionNo: scalar(solution, '登记编号'),
    solutionName: scalar(solution, '溶液名称') || `溶液#${args.solutionId}`,
    actualPrepDate: args.actualPrepDate.trim(),
    backfilledAt: todayStr,
    backfilledAtIso: iso,
    note,
    operatorRole: actorRole,
    operatorName: actorName,
    revision,
    status: '待认领',
    qcId: args.qcId,
    useDate: args.useDate,
  }
  state.backfills.push(bf)

  const row = writeSolutionPrep(Number(args.solutionId), {
    配制日期: bf.actualPrepDate,
    实际配制日期: bf.actualPrepDate,
    补录日期: todayStr,
    补录操作日期: todayStr,
    补录说明: note,
    补录人: actorName,
    证据状态: '已补录待认领',
  })!

  // 把补录挂到该旧瓶所有未交付用例上
  for (const c of state.cases) {
    if (c.solutionId !== bf.solutionId || c.status === '已交付') continue
    c.backfillId = bf.id
    c.backfill = bf
    if (args.useDate) c.useDate = args.useDate
    // 补录记录回写关联质控，保证经办可按质控编号查到这条证据
    if (!bf.qcId) bf.qcId = c.qcId
    if (!bf.useDate) bf.useDate = c.useDate
    const verdict = evaluateUseDayProof(bf.actualPrepDate, c.useDate)
    bf.verdict = verdict
    c.events.push(
      makeEvent(
        'backfill-submitted',
        `配制员 ${actorName} 补录实际配制日期 ${bf.actualPrepDate}（补录操作日 ${todayStr}）：${verdict.reason}`,
        actorName,
        actorRole,
      ),
    )
    if (verdict.state === 'sufficient') {
      c.status = '补证待认领'
      c.blockReason = undefined
    } else {
      c.status = '待核'
      c.blockReason = verdict.reason
    }
    c.updatedAt = iso
  }
  return { bf, row }
}

/** 配制员在溶液台发起的独立补录。 */
export function submitBackfill(input: ApplyBackfillArgs): ActionOutcome {
  const state = loadEvidence()
  try {
    // 若指定了 qcId，先确保唯一用例存在，补录事件才能挂到原待核事项上
    let qc: EntryRow | undefined
    if (input.qcId) {
      qc = listRows('qc').find((q) => Number(q.id) === Number(input.qcId))
      if (qc) ensureCaseForQc(state, qc, Number(input.solutionId), input.useDate ?? '')
    }
    const { bf } = applyBackfill(state, input)
    persist()
    if (qc) {
      const c = getCaseByQcIdInState(state, Number(input.qcId))
      if (c && c.backfillId !== bf.id) {
        c.backfillId = bf.id
        c.backfill = bf
        persist()
      }
    }
    const linked = state.cases.find((c) => c.backfillId === bf.id)
    return {
      ok: true,
      message: `补录已提交（证据 ${bf.id}）：实际配制日期 ${bf.actualPrepDate} 已留痕，补录操作日 ${bf.backfilledAt}。${
        linked ? '已关联原质控待核，等待原复核席认领核验。' : '已保存补录记录，关联质控后可用于用液资格核验。'
      }`,
      backfill: bf,
      case: linked,
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : '补录失败' }
  }
}

function getCaseByQcIdInState(state: EvidenceState, qcId: number): UsageCase | undefined {
  return state.cases.find((c) => c.qcId === Number(qcId))
}

/** 确保某笔质控的唯一用例存在（显式指定旧瓶时以指定为准）。 */
function ensureCaseForQc(
  state: EvidenceState,
  qc: EntryRow,
  solutionId?: number,
  useDate?: string,
): UsageCase {
  const id = caseIdForQc(Number(qc.id))
  const existing = state.cases.find((c) => c.id === id)
  if (existing) {
    if (solutionId && existing.solutionId !== Number(solutionId)) {
      const sol = listRows('solution').find((s) => Number(s.id) === Number(solutionId))
      if (sol) {
        existing.solutionId = Number(sol.id)
        existing.solutionName = scalar(sol, '溶液名称')
        existing.solutionNo = scalar(sol, '登记编号')
        existing.events.push(
          makeEvent('relinked', `用液确认改选旧瓶 #${sol.id}「${existing.solutionName}」，历史绑定以本瓶为准。`, '经办', '经办'),
        )
      }
    }
    if (useDate && !existing.useDate) existing.useDate = useDate
    existing.pendingLocation = pendingLocationLabel(qc, listRows('qc').findIndex((q) => Number(q.id) === Number(qc.id)))
    return existing
  }
  const solutions = listRows('solution')
  const link =
    (solutionId
      ? (() => {
          const sol = solutions.find((s) => Number(s.id) === Number(solutionId))
          return sol ? { solution: sol, useDate: useDate || pickUseDate(qc), matchedBy: 'manual' } : null
        })()
      : resolveSolutionLink(qc, solutions)) ?? null
  if (!link) {
    // 没有可解析的瓶子时，仍建立待核占位，原因在确认时给出
    const ts = nowIso()
    const c: UsageCase = {
      id,
      qcId: Number(qc.id),
      qcNo: scalar(qc, '质控编号') || `QC-${qc.id}`,
      solutionId: Number(solutionId ?? 0),
      solutionName: solutionId ? `溶液#${solutionId}` : '未指定旧瓶',
      solutionNo: '',
      useDate: useDate || pickUseDate(qc),
      readingAccepted: false,
      status: '待核',
      backfill: null,
      pendingLocation: pendingLocationLabel(qc, listRows('qc').findIndex((q) => Number(q.id) === Number(qc.id))),
      createdAt: ts,
      updatedAt: ts,
      events: [makeEvent('case-created', '建立用液资格待核事项（尚未指定旧瓶）。', '系统')],
    }
    state.cases.push(c)
    return c
  }
  const qcIndex = listRows('qc').findIndex((q) => Number(q.id) === Number(qc.id))
  const c = createCaseFromQc(qc, link, qcIndex)
  if (useDate) c.useDate = useDate
  state.cases.push(c)
  return c
}

export interface ConfirmUsageInput {
  qcId: number
  /** 经办/复核在确认页显式选择的旧瓶 id；缺省走关联解析 */
  solutionId?: number
  useDate?: string
  actorRole?: ActorRole | string
  actorName?: string
  /** 合并提交：同时补录实际配制日期 */
  backfillActualDate?: string
  backfillNote?: string
}

/**
 * 用液确认（确认页面的办理动作）。
 * 证据不全时返回 ok:false，并给出原因与原待核位置；用例已落盘，重试不丢事项。
 * 携带 backfillActualDate 时为「补录 + 用液确认」一次提交，全程幂等。
 */
export function confirmUsage(input: ConfirmUsageInput): ActionOutcome {
  const state = loadEvidence()
  const qc = listRows('qc').find((q) => Number(q.id) === Number(input.qcId))
  if (!qc) return { ok: false, message: `没有找到编号为 ${input.qcId} 的质控样` }

  const actorRole = input.actorRole || '经办'
  const actorName = input.actorName || String(actorRole)
  const fingerprint = JSON.stringify({
    qcId: input.qcId,
    solutionId: input.solutionId ?? null,
    useDate: input.useDate ?? '',
    prep: input.backfillActualDate ?? '',
    note: input.backfillNote ?? '',
  })

  // 先确定本次用液对应的那只旧瓶（显式选择优先，其次按条目关联解析）
  let effectiveSolutionId = input.solutionId
  if (!effectiveSolutionId) {
    effectiveSolutionId = resolveSolutionLink(qc, listRows('solution'))?.solution.id
  }
  if (!effectiveSolutionId) {
    return { ok: false, message: '请先选择本次用液对应的标准溶液旧瓶，再提交用液确认' }
  }
  input.solutionId = effectiveSolutionId

  try {
    // 1) 确保唯一待核用例（补录事件要挂到同一事项上；绑定以该旧瓶 id 固化）
    const c = ensureCaseForQc(state, qc, input.solutionId, input.useDate)

    // 2) 合并补录（若有）；applyBackfill 会把补录事件/结论写到上面的用例
    let bf: BackfillRecord | undefined
    if (input.backfillActualDate?.trim()) {
      const applied = applyBackfill(state, {
        solutionId: c.solutionId || Number(effectiveSolutionId ?? 0),
        actualPrepDate: input.backfillActualDate,
        note: input.backfillNote,
        actorRole: '配制员',
        actorName: input.actorName ? `${input.actorName}（配制员）` : '配制员',
        qcId: input.qcId,
        useDate: input.useDate,
      })
      bf = applied.bf
      if (c.backfillId !== bf.id) {
        c.backfillId = bf.id
        c.backfill = bf
      }
    }
    if (input.useDate) c.useDate = input.useDate
    c.updatedAt = nowIso()

    // 幂等重试：同一指纹且已处于成功后的流转状态，不重复追加事件/待办
    const alreadyAccepted = c.lastConfirmFingerprint === fingerprint && (c.status === '补证待认领' || c.status === '可交付' || c.status === '已交付')
    c.lastConfirmFingerprint = fingerprint

    // 3) 读数接受事实保留（并尝试从复核记录补认）
    if (!c.readingAccepted) {
      const reading = detectReadingAcceptance(qc, listRows('review'))
      if (reading.accepted) {
        c.readingAccepted = true
        c.readingAcceptedAt = reading.at || nowIso()
        c.readingAcceptedBy = reading.by
        c.readingSummary = reading.summary
        c.events.push(makeEvent('reading-accepted', `复核席已接受读数（${reading.by ?? '原复核席'}）：${reading.summary ?? '合格'}。`, reading.by ?? '复核员', '复核员'))
      }
    }

    // 4) 按「用液当天」判定证据
    const solutionRow = listRows('solution').find((s) => Number(s.id) === c.solutionId)
    const prepRaw = solutionRow ? String(solutionRow['配制日期'] ?? '') : ''
    const verdict = evaluateUseDayProof(prepRaw, c.useDate)
    if (c.backfill) c.backfill.verdict = verdict

    const location = { path: '/qc', qcId: c.qcId, caseId: c.id, label: c.pendingLocation }
    const bottleLabel = `旧瓶 #${c.solutionId}${c.solutionNo ? `（${c.solutionNo}）` : ''}「${c.solutionName}」`
    const fullReason = `${bottleLabel}：${verdict.reason}`

    if (verdict.state !== 'sufficient') {
      c.status = '待核'
      c.blockReason = fullReason
      if (!alreadyAccepted) {
        c.events.push(
          makeEvent(
            'confirm-blocked',
            `用液确认被拦截：${fullReason}。原待核位置：${c.pendingLocation}。已保留该笔质控与已接受读数，可补证后重试或继续原待核。`,
            actorName,
            actorRole,
          ),
        )
      }
      persist()
      return {
        ok: false,
        message: `用液确认未通过：${fullReason}`,
        reason: fullReason,
        case: c,
        backfill: bf,
        location,
      }
    }

    // 5) 证据充分
    c.blockReason = undefined
    if (c.backfill) {
      // 补录证据必须经原复核席认领核验
      if (c.status !== '可交付' && c.status !== '已交付') c.status = '补证待认领'
      if (!alreadyAccepted) {
        c.events.push(
          makeEvent(
            'usage-confirmed',
            `用液确认提交：${verdict.reason}。补证记录 ${c.backfill.id} 待原复核席认领核验。`,
            actorName,
            actorRole,
          ),
        )
      }
      persist()
      return {
        ok: true,
        message: `用液确认已受理：${verdict.reason}。补证已进入原复核席认领环节。`,
        case: c,
        backfill: bf,
        location,
      }
    }

    // 溶液本来就有合格日期（非补录）：资格可直接核验通过
    if (c.status !== '已交付') c.status = '可交付'
    if (!alreadyAccepted) {
      c.events.push(
        makeEvent('usage-confirmed', `用液确认通过：${verdict.reason}。`, actorName, actorRole),
      )
    }
    stampQcQualification(c.qcId, '用液资格已核验可交付', actorName)
    persist()
    return { ok: true, message: `用液确认通过：${verdict.reason}`, case: c, backfill: bf, location }
  } catch (error) {
    persist()
    return { ok: false, message: error instanceof Error ? error.message : '用液确认失败' }
  }
}

/** 复核员接受质控读数（独立动作；已接受则幂等保留）。 */
export function acceptReading(qcId: number, actorName = '复核员'): ActionOutcome {
  const state = loadEvidence()
  const qc = listRows('qc').find((q) => Number(q.id) === Number(qcId))
  if (!qc) return { ok: false, message: `没有找到编号为 ${qcId} 的质控样` }
  const c = ensureCaseForQc(state, qc)
  if (c.readingAccepted) {
    persist()
    return { ok: true, message: '该质控读数此前已被复核席接受，读数保持不变，无须重录。', case: c }
  }
  c.readingAccepted = true
  c.readingAcceptedAt = nowIso()
  c.readingAcceptedBy = actorName
  c.readingSummary = `标称值 ${scalar(qc, '标称值') || '—'}，实测值 ${scalar(qc, '实测值') || '—'}，复核员接受读数`
  c.updatedAt = nowIso()
  c.events.push(makeEvent('reading-accepted', `复核员 ${actorName} 接受本次质控读数（${c.readingSummary}）。`, actorName, '复核员'))
  persist()
  return { ok: true, message: '质控读数已接受并留痕；接下来只剩用液资格待核。', case: c }
}

/** 复核席认领补证并完成用液资格核验。 */
export function claimVerification(caseId: string, actorName = '复核员'): ActionOutcome {
  const state = loadEvidence()
  const c = state.cases.find((item) => item.id === caseId)
  if (!c) return { ok: false, message: `没有找到待核事项 ${caseId}` }

  const solutionRow = listRows('solution').find((s) => Number(s.id) === c.solutionId)
  const verdict = evaluateUseDayProof(solutionRow ? String(solutionRow['配制日期'] ?? '') : '', c.useDate)
  c.updatedAt = nowIso()

  if (verdict.state !== 'sufficient') {
    c.status = '待核'
    c.blockReason = verdict.reason
    c.events.push(
      makeEvent('claim-rejected', `原复核席 ${actorName} 认领补证后核验：${verdict.reason}。事项继续待核，已接受读数保留。`, actorName, '复核员'),
    )
    persist()
    return { ok: false, message: `认领核验未通过：${verdict.reason}`, reason: verdict.reason, case: c }
  }

  // 幂等：已认领且可交付，不重复登记
  if (c.claimBy && c.status === '可交付') {
    return { ok: true, message: '该补证已由原复核席认领并核验通过，无需重复认领。', case: c }
  }

  c.claimBy = actorName
  c.claimAt = nowIso()
  c.status = '可交付'
  c.blockReason = undefined
  // 同步更新规范补录记录（state.backfills）与用例内嵌引用，保证经办查询面状态一致
  const canonicalBf = c.backfillId ? state.backfills.find((b) => b.id === c.backfillId) : undefined
  if (canonicalBf) {
    canonicalBf.status = '已受理'
    canonicalBf.acceptedBy = actorName
    canonicalBf.acceptedAt = nowIso()
    canonicalBf.verdict = verdict
    c.backfill = canonicalBf
  } else if (c.backfill) {
    c.backfill.status = '已受理'
    c.backfill.acceptedBy = actorName
    c.backfill.acceptedAt = nowIso()
    c.backfill.verdict = verdict
  }
  c.events.push(
    makeEvent(
      'claim-accepted',
      `原复核席 ${actorName} 认领补证 ${c.backfill?.id ?? '—'} 并核验：${verdict.reason}。该质控读数可以交付。`,
      actorName,
      '复核员',
    ),
  )
  stampQcQualification(c.qcId, '补证已受理，用液资格核验通过（可交付）', actorName)
  persist()
  return { ok: true, message: '已认领补证并核验通过：该质控读数现在可以交付。', case: c }
}

/** 经办在证据仍不确定时继续原待核；只追加办理记录，绝不触碰已接受读数。 */
export function continuePending(caseId: string, actorName = '经办', note = ''): ActionOutcome {
  const state = loadEvidence()
  const c = state.cases.find((item) => item.id === caseId)
  if (!c) return { ok: false, message: `没有找到待核事项 ${caseId}` }
  c.handlerNote = note.trim() || c.handlerNote
  c.updatedAt = nowIso()
  c.events.push(
    makeEvent(
      'handler-continue',
      `经办 ${actorName} 重新打开原待核事项继续办理${note.trim() ? `，备注：${note.trim()}` : ''}；已接受读数与既有补录均保留。`,
      actorName,
      '经办',
    ),
  )
  persist()
  return { ok: true, message: `已继续原待核事项 ${c.id}，已接受的读数保持不变。`, case: c }
}

/** 交付质控读数（资格核验通过后）。 */
export function deliverReading(caseId: string, actorName = '复核员'): ActionOutcome {
  const state = loadEvidence()
  const c = state.cases.find((item) => item.id === caseId)
  if (!c) return { ok: false, message: `没有找到待核事项 ${caseId}` }
  if (c.status === '已交付' || c.deliveredAt) {
    return { ok: true, message: '该质控读数已经交付，未重复办理。', case: c }
  }
  if (c.status !== '可交付') {
    return { ok: false, message: '用液资格尚未由原复核席核验通过，不能交付读数。', case: c }
  }
  c.status = '已交付'
  c.deliveredAt = nowIso()
  c.deliveredBy = actorName
  c.updatedAt = nowIso()
  c.events.push(makeEvent('delivered', `复核席 ${actorName} 交付质控读数（${c.qcNo}），依据 ${c.backfill?.id ? `补证 ${c.backfill.id}` : '溶液原始日期'}。`, actorName, '复核员'))
  stampQcQualification(c.qcId, '质控读数已交付', actorName)
  persist()
  return { ok: true, message: `质控 ${c.qcNo} 的读数已交付。`, case: c }
}

function stampQcQualification(qcId: number, text: string, actor: string): void {
  const rows = listRows('qc')
  const index = rows.findIndex((q) => Number(q.id) === Number(qcId))
  if (index < 0) return
  const updated: EntryRow = {
    ...rows[index],
    用液资格状态: text,
    用液资格办理人: actor,
    用液资格办理时间: nowIso(),
  }
  const next = [...rows]
  next[index] = updated
  saveRows('qc', next)
}

// ---------------------------------------------------------------
// 查询
// ---------------------------------------------------------------

export interface EvidenceQuery {
  keyword?: string
  status?: CaseStatus | ''
}

export function queryCases(query: EvidenceQuery = {}): UsageCase[] {
  const kw = query.keyword?.trim().toLowerCase()
  return listCases().filter((c) => {
    if (query.status && c.status !== query.status) return false
    if (!kw) return true
    const hay = [c.id, c.qcNo, c.solutionNo, c.solutionName, c.backfillId ?? '', c.blockReason ?? '']
      .join(' ')
      .toLowerCase()
    return hay.includes(kw)
  })
}

export function queryBackfills(keyword = ''): BackfillRecord[] {
  const kw = keyword.trim().toLowerCase()
  const state = loadEvidence()
  return listBackfills().filter((b) => {
    if (!kw) return true
    const linkedQc = state.cases
      .filter((c) => c.backfillId === b.id)
      .map((c) => `${c.qcNo} ${c.qcId}`)
      .join(' ')
    return [b.id, b.solutionNo, b.solutionName, b.actualPrepDate, b.note, b.operatorName, b.qcId ? String(b.qcId) : '', linkedQc]
      .join(' ')
      .toLowerCase()
      .includes(kw)
  })
}

/** 最后一笔缺配制日期（含无法解析）的溶液 —— 移动端 340 行场景的目标行。 */
export function lastMissingPrepSolution(): EntryRow | undefined {
  const rows = listRows('solution')
  for (let i = rows.length - 1; i >= 0; i--) {
    if (isPrepDateMissing(rows[i])) return rows[i]
  }
  return undefined
}

/** 某用例当前的证据结论（供 UI 实时展示）。 */
export function currentVerdict(c: UsageCase): ValidityVerdict {
  const sol = listRows('solution').find((s) => Number(s.id) === c.solutionId)
  return evaluateUseDayProof(sol ? String(sol['配制日期'] ?? '') : '', c.useDate)
}
