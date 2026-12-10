// @ts-nocheck
/**
 * SOL-1 回归测试：
 * - 缺配制日期的溶液在浓度有效期检查中必须判异常（不得全部通过）
 * - 用液资格按「用液当天」90 天窗口判定
 * - 同一笔质控只有一个待核事项；读数接受事实保留
 * - 补录绑定同一只旧瓶 id，同名新溶液不能顶替
 * - 补录+用液确认合并提交幂等，中断重试不丢已完成事项
 * - 认领 → 可交付 → 交付 状态机与重复办理幂等
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { listRows, saveRows } from '@/data/local-store'
import type { EntryRow } from '@/data/types'
import { checkSolutionExpiry, runAllChecks } from './cross-module'
import { evaluateUseDayProof } from './date-utils'
import {
  claimVerification,
  confirmUsage,
  continuePending,
  deliverReading,
  getCaseByQc,
  queryCases,
  reconcileFromEntries,
  resetEvidenceState,
  submitBackfill,
} from './solution-evidence'

function row(over: Partial<EntryRow> & Record<string, unknown>): EntryRow {
  return { id: 1, status: '已确认', pending: false, abnormal: false, ...over } as EntryRow
}

function seed(opts: { solutions?: EntryRow[]; qcs?: EntryRow[]; reviews?: EntryRow[] } = {}) {
  saveRows('solution', opts.solutions ?? [])
  saveRows('qc', opts.qcs ?? [])
  saveRows('review', opts.reviews ?? [])
}

const OLD_BOTTLE = () =>
  row({
    id: 340,
    '溶液名称': '硝酸盐标准溶液（旧瓶）',
    '配制浓度': '0.1000 mg/L',
    '配制日期': '',
    '登记编号': 'SOL-OLD-340',
    status: '已确认',
  })

const LEGACY_QC = () =>
  row({
    id: 1001,
    status: '待确认',
    pending: true,
    abnormal: true,
    '质控编号': 'QC-LEGACY-01',
    '标称值': '10.00',
    '实测值': '10.20',
    '质控日期': '2026-11-20',
    '所用溶液编号': 'SOL-OLD-340',
  })

const ACCEPT_REVIEW = () =>
  row({
    id: 9001,
    status: '已确认',
    '分析编号': 'QC-LEGACY-01',
    '复核结论': '质控读数已接受，偏差合格；用液资格待核',
    '复核人': '复核员乙',
  })

beforeEach(() => {
  localStorage.clear()
  resetEvidenceState()
  seed()
})

describe('checkSolutionExpiry 缺日期修复', () => {
  it('缺少配制日期的已确认溶液产生失败检查，而不是被跳过', () => {
    seed({ solutions: [OLD_BOTTLE()] })
    const checks = checkSolutionExpiry()
    const missing = checks.filter((c) => c.id === 'solution-evidence-missing-340')
    expect(missing).toHaveLength(1)
    expect(missing[0].ok).toBe(false)
    expect(missing[0].summary).toContain('缺少配制日期')
    expect(missing[0].detail).toContain('实际配制日期')
  })

  it('缺日期检查不依赖状态（草稿存量同样暴露）', () => {
    seed({ solutions: [row({ id: 7, status: '草稿', '溶液名称': '草稿旧瓶', '配制日期': '', '登记编号': 'SOL-D7' })] })
    const checks = checkSolutionExpiry()
    expect(checks.some((c) => c.id === 'solution-evidence-missing-7' && !c.ok)).toBe(true)
  })

  it('日期在 90 天内的溶液不产生检查项', () => {
    seed({
      solutions: [
        row({ id: 1, '溶液名称': '新溶液', '配制日期': new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10), '登记编号': 'S1' }),
      ],
    })
    expect(checkSolutionExpiry()).toHaveLength(0)
  })

  it('runAllChecks 全量入口同样不得把缺日期溶液判为通过', () => {
    seed({ solutions: [OLD_BOTTLE()] })
    const result = runAllChecks()
    const missing = result.checks.filter((c) => c.id === 'solution-evidence-missing-340')
    expect(missing).toHaveLength(1)
    expect(missing[0].ok).toBe(false)
    expect(result.hasFailed).toBe(true)
    expect(result.moduleSummary.solution.failed).toBeGreaterThan(0)
  })
})

describe('evaluateUseDayProof 用液当天窗口', () => {
  it('配制日后 41 天用液 → 充分', () => {
    const v = evaluateUseDayProof('2026-10-10', '2026-11-20')
    expect(v.state).toBe('sufficient')
    expect(v.days).toBe(41)
  })
  it('超过 90 天 → expired', () => {
    expect(evaluateUseDayProof('2026-01-01', '2026-06-01').state).toBe('expired')
  })
  it('配制日晚于用液日 → future-prep', () => {
    expect(evaluateUseDayProof('2026-12-01', '2026-11-20').state).toBe('future-prep')
  })
  it('缺配制日期 → missing-prep', () => {
    expect(evaluateUseDayProof('', '2026-11-20').state).toBe('missing-prep')
    expect(evaluateUseDayProof('不是日期', '2026-11-20').state).toBe('missing-prep')
  })
})

describe('对账与唯一待办', () => {
  it('从条目关联出唯一用例，并从复核记录识别已接受读数', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    const state1 = reconcileFromEntries()
    const state2 = reconcileFromEntries()
    expect(state1.cases).toHaveLength(1)
    expect(state2.cases).toHaveLength(1)
    const c = getCaseByQc(1001)!
    expect(c.id).toBe('USAGE-QC-1001')
    expect(c.solutionId).toBe(340)
    expect(c.useDate).toBe('2026-11-20')
    expect(c.readingAccepted).toBe(true)
    expect(c.readingAcceptedBy).toBe('复核员乙')
    expect(c.status).toBe('待核')
  })

  it('同一笔质控重复打开/对账不产生重复待办或重复事件', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    reconcileFromEntries()
    reconcileFromEntries()
    reconcileFromEntries()
    const c = getCaseByQc(1001)!
    const created = c.events.filter((e) => e.type === 'case-created')
    expect(created).toHaveLength(1)
  })
})

describe('用液确认失败 → 补录 → 认领 → 交付', () => {
  it('证据不全时确认失败并给出原因与原待核位置，事项已落盘', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    const res = confirmUsage({ qcId: 1001, actorRole: '经办' })
    expect(res.ok).toBe(false)
    expect(res.reason).toContain('缺少可识别的实际配制日期')
    expect(res.location?.label).toContain('QC-LEGACY-01')
    const c = getCaseByQc(1001)!
    expect(c.status).toBe('待核')
    expect(c.blockReason).toContain('证据不全')
    expect(c.readingAccepted).toBe(true) // 既成读数不丢
  })

  it('配制员补录真实日期后，用例进入补证待认领且结论充分', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    reconcileFromEntries()
    const bf = submitBackfill({
      solutionId: 340,
      actualPrepDate: '2026-10-10',
      note: '依据原始配制记录本补录',
      actorRole: '配制员',
      actorName: '配制员甲',
      qcId: 1001,
      useDate: '2026-11-20',
    })
    expect(bf.ok).toBe(true)
    expect(bf.backfill!.id).toBe('BF-340-001')
    // 旧瓶行被写入实际日期，并保留补录操作日留痕
    const sol = listRows('solution').find((s) => s.id === 340)!
    expect(sol['配制日期']).toBe('2026-10-10')
    expect(sol['补录日期']).toBe(new Date().toISOString().slice(0, 10))
    const c = getCaseByQc(1001)!
    expect(c.status).toBe('补证待认领')
    expect(c.backfillId).toBe('BF-340-001')
    expect(c.readingAccepted).toBe(true)
  })

  it('复核员认领核验通过 → 可交付 → 交付；重复认领/交付幂等', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    reconcileFromEntries()
    submitBackfill({ solutionId: 340, actualPrepDate: '2026-10-10', qcId: 1001, useDate: '2026-11-20' })
    const claim1 = claimVerification('USAGE-QC-1001', '复核员乙')
    expect(claim1.ok).toBe(true)
    expect(getCaseByQc(1001)!.status).toBe('可交付')
    expect(getCaseByQc(1001)!.backfill!.status).toBe('已受理')
    const claim2 = claimVerification('USAGE-QC-1001', '复核员乙')
    expect(claim2.ok).toBe(true)
    const deliver1 = deliverReading('USAGE-QC-1001', '复核员乙')
    expect(deliver1.ok).toBe(true)
    expect(getCaseByQc(1001)!.status).toBe('已交付')
    const deliver2 = deliverReading('USAGE-QC-1001', '复核员乙')
    expect(deliver2.ok).toBe(true)
    // 只有一次认领/交付事件
    const c = getCaseByQc(1001)!
    expect(c.events.filter((e) => e.type === 'claim-accepted')).toHaveLength(1)
    expect(c.events.filter((e) => e.type === 'delivered')).toHaveLength(1)
  })

  it('补录日期仍超窗时认领被拒，事项继续待核且读数保留', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    reconcileFromEntries()
    submitBackfill({ solutionId: 340, actualPrepDate: '2026-01-01', qcId: 1001, useDate: '2026-11-20' })
    const claim = claimVerification('USAGE-QC-1001', '复核员乙')
    expect(claim.ok).toBe(false)
    expect(claim.reason).toContain('超过 90 天')
    const c = getCaseByQc(1001)!
    expect(c.status).toBe('待核')
    expect(c.readingAccepted).toBe(true)
    const cont = continuePending('USAGE-QC-1001', '经办', '等配制员核对原始记录')
    expect(cont.ok).toBe(true)
    expect(getCaseByQc(1001)!.handlerNote).toContain('原始记录')
  })
})

describe('合并提交与身份隔离', () => {
  it('补录与用液确认一次提交成功，重复提交不产生重复补录/事件', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    const payload = {
      qcId: 1001,
      solutionId: 340,
      useDate: '2026-11-20',
      backfillActualDate: '2026-10-10',
      backfillNote: '原始记录本第 12 页',
    }
    const r1 = confirmUsage(payload)
    expect(r1.ok).toBe(true)
    expect(r1.case!.status).toBe('补证待认领')
    const r2 = confirmUsage({ ...payload })
    expect(r2.ok).toBe(true)
    const state = reconcileFromEntries()
    expect(state.backfills).toHaveLength(1)
    const c = getCaseByQc(1001)!
    expect(c.events.filter((e) => e.type === 'backfill-submitted')).toHaveLength(1)
    expect(c.events.filter((e) => e.type === 'usage-confirmed')).toHaveLength(1)
  })

  it('之后新登记的同名溶液（不同 id）不能解决旧瓶历史用途', () => {
    seed({ solutions: [OLD_BOTTLE()], qcs: [LEGACY_QC()], reviews: [ACCEPT_REVIEW()] })
    confirmUsage({ qcId: 1001, solutionId: 340, useDate: '2026-11-20' }) // 先被拦
    // 配制员先补旧瓶
    confirmUsage({
      qcId: 1001,
      solutionId: 340,
      useDate: '2026-11-20',
      backfillActualDate: '2026-10-10',
      backfillNote: '旧瓶原始记录',
    })
    // 随后有人新登记一只同名溶液，日期很新
    const rows = listRows('solution')
    saveRows('solution', [
      ...rows,
      row({ id: 341, status: '已确认', '溶液名称': '硝酸盐标准溶液（旧瓶）', '配制日期': '2026-12-01', '登记编号': 'SOL-NEW-341' }),
    ])
    reconcileFromEntries()
    const c = getCaseByQc(1001)!
    expect(c.solutionId).toBe(340) // 绑定不漂移
    expect(c.backfill!.solutionId).toBe(340)
    expect(c.status).toBe('补证待认领')
    const cases = queryCases({ keyword: '硝酸盐' })
    expect(cases[0].solutionId).toBe(340)
  })

  it('没有可用旧瓶时确认给出明确错误', () => {
    seed({ solutions: [], qcs: [LEGACY_QC()], reviews: [] })
    const res = confirmUsage({ qcId: 1001 })
    expect(res.ok).toBe(false)
    expect(res.message).toContain('选择')
  })
})
