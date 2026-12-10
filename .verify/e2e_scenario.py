#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SOL-1 端到端验收脚本（自研验证，非评分器）。
复现任务描述的完整业务场景：
- 340 条溶液、390x844 Chromium；最后一笔缺证旧瓶位于第 340 行；
- 「检查标准溶液浓度有效期」缺日期不再全部通过；
- 证据不全时用液确认失败，给出原因与原待核位置；
- 配制员补录「实际配制日期」（非今天），几何上弹窗主按钮距页首 <=1200；
- 经办查询受理记录、重开原质控看到可交付/待认领状态；
- 重复打开不产生重复待办；同名新溶液不顶替旧瓶；
- 补录+用液确认合并提交与重试幂等；复核员认领→交付；状态持久化。
"""
import json
import os
import sys
import traceback
from pathlib import Path

from playwright.sync_api import sync_playwright

BASE = os.environ.get("E2E_BASE", "http://127.0.0.1:5173")
SHOT_DIR = Path("/workspace/.verify/shots")
SHOT_DIR.mkdir(parents=True, exist_ok=True)

results = []

def check(name, cond, detail=""):
    results.append((name, bool(cond), detail))
    print(("PASS" if cond else "FAIL"), "-", name, ("" if cond else f":: {detail}"))
    if not cond:
        raise AssertionError(f"{name} :: {detail}")

def build_storage():
    sols = []
    for i in range(1, 341):
        missing = i in (338, 339, 340)
        # 正常行日期都在 2026-10-01 ~ 2026-11-30，相对 2026-12-10 均在 90 天内
        day = 1 + (i % 28)
        month = 10 if i % 2 == 0 else 11
        sols.append({
            "id": i, "status": "已确认", "pending": False, "abnormal": False,
            "溶液名称": f"标准溶液{i:03d}号",
            "配制浓度": "0.1000 mg/L",
            "配制日期": "" if missing else f"2026-{month:02d}-{day:02d}",
            "登记编号": f"SOL-{i:04d}",
            "负责人": "配制员", "生效版本": "v1", "附注": "生产用液台存量",
        })
    old1 = sols[339]  # id 340
    old1.update({
        "溶液名称": "硝酸盐标准溶液（旧瓶）",
        "配制浓度": "0.1000 mg/L",
        "配制日期": "",
        "登记编号": "SOL-OLD-340",
        "附注": "历史存量旧瓶，原始配制记录待补",
    })
    old2 = sols[338]  # id 339
    old2.update({
        "溶液名称": "盐酸标准溶液（旧瓶）",
        "配制浓度": "0.0500 mol/L",
        "配制日期": "",
        "登记编号": "SOL-OLD-339",
        "附注": "第二只缺证旧瓶，用于合并提交/重试场景",
    })
    miss338 = sols[337]  # id 338 保持普通缺证（无质控）
    miss338.update({"溶液名称": " EDTA 标准溶液（待查）", "登记编号": "SOL-MISS-338", "配制日期": ""})

    qc1 = {
        "id": 1001, "status": "待确认", "pending": True, "abnormal": True,
        "质控编号": "QC-LEGACY-01", "标称值": "10.00", "实测值": "10.20",
        "质控日期": "2026-11-20", "所用溶液编号": "SOL-OLD-340",
        "登记编号": "QC-LEGACY-01", "负责人": "质控员", "生效版本": "v1", "附注": "旧瓶用液质控 A",
    }
    qc2 = {
        "id": 1002, "status": "待确认", "pending": True, "abnormal": True,
        "质控编号": "QC-LEGACY-02", "标称值": "0.0500", "实测值": "0.0498",
        "质控日期": "2026-11-15", "所用溶液编号": "SOL-OLD-339",
        "登记编号": "QC-LEGACY-02", "负责人": "质控员", "生效版本": "v1", "附注": "旧瓶用液质控 B",
    }
    reviews = [
        {"id": 9001, "status": "已确认", "pending": False, "abnormal": False,
         "分析编号": "QC-LEGACY-01", "复核结论": "质控读数已接受，偏差合格；用液资格待核",
         "复核人": "复核员乙", "登记编号": "REV-9001", "负责人": "复核员乙", "生效版本": "v1", "附注": ""},
        {"id": 9002, "status": "已确认", "pending": False, "abnormal": False,
         "分析编号": "QC-LEGACY-02", "复核结论": "读数接受，待核溶液资格",
         "复核人": "复核员丙", "登记编号": "REV-9002", "负责人": "复核员丙", "生效版本": "v1", "附注": ""},
    ]
    return {"solution": sols, "qc": [qc1, qc2], "review": reviews}


def evidence_state(page):
    return page.evaluate("""() => {
        const raw = localStorage.getItem('lab-analysis-desk:solution-usage-v1');
        return raw ? JSON.parse(raw) : {cases: [], backfills: []};
    }""")


def entries_solution(page, sid):
    return page.evaluate("""(id) => {
        const data = JSON.parse(localStorage.getItem('lab-analysis-desk:entries') || '{}');
        const rows = data.solution || [];
        return rows.find(r => Number(r.id) === id) || null;
    }""", sid)


def main():
    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
        context = browser.new_context(viewport={"width": 390, "height": 844}, locale="zh-CN")
        page = context.new_page()
        page.on("console", lambda m: print("BROWSER:", m.type, m.text[:200]) if m.type == "error" else None)
        page.on("pageerror", lambda e: print("PAGEERROR:", e))

        # ---------- 播种 340 条 ----------
        page.goto(f"{BASE}/", wait_until="networkidle")
        page.evaluate("""(data) => {
            const raw = localStorage.getItem('lab-analysis-desk:entries');
            const cur = raw ? JSON.parse(raw) : {};
            for (const [k, v] of Object.entries(data)) cur[k] = v;
            localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(cur));
            localStorage.removeItem('lab-analysis-desk:solution-usage-v1');
            localStorage.removeItem('lab-analysis-desk:role');
        }""", build_storage())

        # ---------- 阶段 1：检查入口不得全部通过 ----------
        page.goto(f"{BASE}/solution", wait_until="networkidle")
        page.wait_for_selector('[data-testid="row-340"]')
        btn_pos = page.locator('[data-testid="action-340-登记溶液"]').evaluate(
            "el => { const r = el.getBoundingClientRect(); return {vp: r.top, doc: r.top + window.scrollY}; }")
        print("INFO 最后一行『登记溶液』按钮位置:", btn_pos)
        check("340 行渲染且末行登记按钮深埋（文档坐标 > 40000px）", btn_pos["doc"] > 40000, str(btn_pos))

        page.get_by_role("button", name="检查标准溶液浓度有效期", exact=True).click()
        page.wait_for_timeout(300)
        badge = page.locator(".cross-status-badge").first.inner_text()
        print("INFO 检查徽章:", badge)
        check("缺日期时检查结果显示异常而非全部通过", "异常" in badge and "全部通过" not in badge, badge)
        missing_items = page.locator(".cross-check-item").filter(has_text="缺少配制日期")
        check("至少 3 条缺配制日期检查项", missing_items.count() >= 3, f"count={missing_items.count()}")
        old_item = page.locator(".cross-check-item").filter(has_text="硝酸盐标准溶液（旧瓶）").first
        check("旧瓶检查项说明需补录实际配制日期", "实际配制日期" in old_item.inner_text())
        page.screenshot(path=str(SHOT_DIR / "01-check-failed.png"), full_page=False)

        # ---------- 阶段 2：SOL-1 同笔用液先在确认页被拦截 ----------
        page.goto(f"{BASE}/qc", wait_until="networkidle")
        page.wait_for_selector('[data-testid="usage-1001"]')
        page.locator('[data-testid="usage-1001"]').click()
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        sel_val = page.locator('[data-testid="usage-solution-select"]').input_value()
        use_val = page.locator('[data-testid="usage-use-date"]').input_value()
        print("INFO QC1001 默认旧瓶/用液日:", sel_val, use_val)
        check("确认页自动绑定旧瓶 #340", sel_val == "340", sel_val)
        check("确认页自动带出用液日期 2026-11-20", use_val == "2026-11-20", use_val)
        check("缺日期旧瓶展示合并补录区", page.locator('[data-testid="combined-backfill-box"]').is_visible())
        page.locator('[data-testid="submit-usage-confirm"]').click()
        alert = page.wait_for_selector('[data-testid="usage-block-alert"]:visible', timeout=5000)
        alert_text = alert.inner_text()
        print("INFO 拦截告警:", alert_text.replace("\n", " | ")[:300])
        check("失败原因告知证据不全/缺配制日期", "配制日期" in alert_text and ("证据不全" in alert_text or "无法证明" in alert_text), alert_text)
        check("告知原待核位置（QC-LEGACY-01 / USAGE-QC-1001）", "QC-LEGACY-01" in alert_text and "USAGE-QC-1001" in alert_text, alert_text)
        es = evidence_state(page)
        c1001 = next((c for c in es["cases"] if c["qcId"] == 1001), None)
        check("拦截后原待核事项已落盘且唯一", c1001 is not None and c1001["status"] == "待核", json.dumps(c1001, ensure_ascii=False)[:300])
        check("已接受读数在拦截后保留", c1001 and c1001["readingAccepted"] is True)
        page.locator('[data-testid="locate-original-pending"]').click()
        page.wait_for_timeout(600)
        check("定位按钮关闭弹窗并回到待核卡片", page.locator('[data-testid="usage-dialog"]').count() == 0 or not page.locator('[data-testid="usage-dialog"]').is_visible())
        page.screenshot(path=str(SHOT_DIR / "02-blocked.png"))

        # ---------- 阶段 3：移动端从最后一笔缺证打开补录（几何 + 填实际日期） ----------
        page.goto(f"{BASE}/solution", wait_until="networkidle")
        page.wait_for_selector('[data-testid="backfill-340"]')
        page.locator('[data-testid="backfill-340"]').scroll_into_view_if_needed()
        page.locator('[data-testid="backfill-340"]').click()
        page.wait_for_selector('[data-testid="backfill-dialog"]:visible')
        page.wait_for_selector('[data-testid="backfill-actual-date"]')
        sub_pos = page.locator('[data-testid="submit-backfill"]').evaluate(
            "el => { const r = el.getBoundingClientRect(); return {vp: r.top, doc: r.top + window.scrollY, h: r.height}; }")
        date_box = page.locator('[data-testid="backfill-actual-date"]').bounding_box()
        print("INFO 补录提交按钮位置:", sub_pos, " date box:", date_box)
        check("补录主按钮上缘到页首 <= 1200px（视口坐标）", sub_pos["vp"] <= 1200, str(sub_pos))
        check("补录主按钮文档坐标 <= 1200px", sub_pos["doc"] <= 1200, str(sub_pos))
        check("日期输入框在视口内可操作", date_box and 0 <= date_box["y"] <= 844 and date_box["height"] > 0, str(date_box))
        date_val_before = page.locator('[data-testid="backfill-actual-date"]').input_value()
        check("实际配制日期默认为空（不拿今天冒充）", date_val_before == "", repr(date_val_before))
        page.locator('[data-testid="backfill-actual-date"]').fill("2026-10-10")
        page.locator('[data-testid="backfill-note"]').fill("依据 2026 年原始配制记录本第 12 页补录")
        page.screenshot(path=str(SHOT_DIR / "03-backfill-dialog.png"))
        page.locator('[data-testid="submit-backfill"]').click()
        msg = page.wait_for_selector('[data-testid="backfill-message"]', timeout=5000)
        msg_text = msg.inner_text()
        print("INFO 补录回执:", msg_text)
        check("补录成功回执含证据编号与实际日期", "BF-340-001" in msg_text and "2026-10-10" in msg_text, msg_text)
        sol340 = entries_solution(page, 340)
        check("旧瓶行配制日期写为实际日期 2026-10-10", sol340 and sol340["配制日期"] == "2026-10-10", json.dumps(sol340, ensure_ascii=False)[:300])
        check("补录操作日单独留痕为今天 2026-12-10", sol340 and sol340.get("补录日期") == "2026-12-10", str(sol340 and sol340.get("补录日期")))
        es = evidence_state(page)
        bf340 = next((b for b in es["backfills"] if b["id"] == "BF-340-001"), None)
        check("补录记录状态为待认领（需原复核席）", bf340 and bf340["status"] == "待认领" and bf340["actualPrepDate"] == "2026-10-10", json.dumps(bf340, ensure_ascii=False)[:300])
        c1001 = next(c for c in es["cases"] if c["qcId"] == 1001)
        check("QC1001 进入补证待认领且结论充分（41 天）", c1001["status"] == "补证待认领" and "41" in (c1001.get("backfill", {}).get("verdict", {}).get("reason", "") or ""), c1001["status"])
        page.locator('[data-testid="backfill-done"]').click()
        page.wait_for_timeout(300)

        # 经办查询面：能查到受理/补证记录
        page.fill('[data-testid="evidence-query"]', "QC-LEGACY-01")
        page.wait_for_selector('[data-testid="backfill-record-BF-340-001"]')
        check("经办可查询到 BF-340-001 补录记录", page.locator('[data-testid="backfill-record-BF-340-001"]').is_visible())
        check("查询结果展示待认领状态", "待认领" in page.locator('[data-testid="backfill-record-BF-340-001"]').inner_text())
        page.fill('[data-testid="evidence-query"]', "")

        # ---------- 阶段 4：经办重开原质控，看到可交付结论/待认领 ----------
        page.goto(f"{BASE}/qc?case=1001", wait_until="networkidle")
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        badge_txt = page.locator('[data-testid="case-status-badge"]').inner_text()
        verdict_txt = page.locator('[data-testid="live-verdict"]').inner_text() if page.locator('[data-testid="live-verdict"]').count() else ""
        # 弹窗里的实时结论基于选中瓶+用液日；补录日期已写入溶液行，应显示充分
        print("INFO 经办重开徽章:", badge_txt, "| 结论:", verdict_txt[:160])
        check("经办看到状态为补证待认领", badge_txt == "补证待认领", badge_txt)
        dialog_text = page.locator('[data-testid="usage-dialog"]').inner_text()
        check("弹窗展示补证足以证明用液当天有效", "足以证明用液当天有效" in dialog_text and "41 天" in dialog_text, dialog_text[:400])
        check("读数已接受事实仍在（无须重录）", "复核员已接受本次质控读数" in dialog_text)
        check("提供复核员认领按钮", page.locator('[data-testid="claim-verify"]').is_visible())
        # 经办继续原待核（备注），不改变状态、不丢读数
        page.fill('[data-testid="handler-note"]', "经办核对：补证日期与原始记录一致，请复核席认领")
        page.locator('[data-testid="continue-case"]').click()
        page.wait_for_timeout(400)
        succ = page.locator('[data-testid="usage-success"]').inner_text()
        check("经办继续原待核有回执", "继续原待核" in succ, succ)
        es = evidence_state(page)
        c1001 = next(c for c in es["cases"] if c["qcId"] == 1001)
        check("继续办理后状态仍为补证待认领、读数仍接受", c1001["status"] == "补证待认领" and c1001["readingAccepted"] is True and "请复核席认领" in (c1001.get("handlerNote") or ""))
        page.locator('[data-testid="usage-close"]').click()
        page.wait_for_timeout(300)
        hint = page.locator('[data-testid="usage-case-card-1001"] [data-testid="claim-hint"]')
        check("列表卡片提示须原复核席认领补证", hint.count() == 1 and "原复核席认领" in hint.inner_text(), hint.inner_text() if hint.count() else "no hint")

        # ---------- 阶段 5：重复打开不产生重复待办 ----------
        for _ in range(2):
            page.locator('[data-testid="open-usage-1001"]').click()
            page.wait_for_selector('[data-testid="usage-dialog"]:visible')
            page.locator('[data-testid="usage-close"]').click()
            page.wait_for_timeout(200)
        card_count = page.locator('[data-testid^="usage-case-card-"]').count()
        es = evidence_state(page)
        check("质控台只有 2 个唯一用例卡片（1001/1002）", card_count == 2, f"cards={card_count}")
        check("证据存储只有 2 个用例", len(es["cases"]) == 2, f"cases={len(es['cases'])}")
        page.reload(wait_until="networkidle")
        page.wait_for_selector('[data-testid="qc-usage-desk"]')
        es = evidence_state(page)
        check("刷新后用例/补录持久化且无重复", len(es["cases"]) == 2 and len([b for b in es["backfills"] if b["id"] == "BF-340-001"]) == 1)
        # /qc?case=1001 深链会自动弹窗，先关闭再操作席位切换器
        if page.locator('[data-testid="usage-dialog"]:visible').count():
            page.locator('[data-testid="usage-close"]').click()
            page.wait_for_timeout(200)

        # 角色切换器可用并持久化
        page.locator('[data-testid="role-reviewer"]').click()
        page.wait_for_timeout(150)
        role = page.evaluate("() => localStorage.getItem('lab-analysis-desk:role')")
        check("角色切换到复核员并持久化", role == "reviewer", role)

        # ---------- 阶段 6：复核员认领 → 交付（原事项继续，无重录） ----------
        page.locator('[data-testid="open-usage-1001"]').click()
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        page.locator('[data-testid="claim-verify"]').click()
        page.wait_for_timeout(500)
        badge_txt = page.locator('[data-testid="case-status-badge"]').inner_text()
        check("认领核验后状态变为可交付", badge_txt == "可交付", badge_txt)
        check("出现交付读数按钮", page.locator('[data-testid="deliver-reading"]').is_visible())
        es = evidence_state(page)
        bf340 = next(b for b in es["backfills"] if b["id"] == "BF-340-001")
        c1001 = next(c for c in es["cases"] if c["qcId"] == 1001)
        check("补录记录变为已受理且登记复核人", bf340["status"] == "已受理" and bf340.get("acceptedBy") == "复核员", json.dumps(bf340, ensure_ascii=False)[:200])
        check("认领事件仅一条", len([e for e in c1001["events"] if e["type"] == "claim-accepted"]) == 1)
        page.locator('[data-testid="deliver-reading"]').click()
        page.wait_for_timeout(500)
        badge_txt = page.locator('[data-testid="case-status-badge"]').inner_text()
        check("交付后状态为已交付", badge_txt == "已交付", badge_txt)
        check("显示已交付横幅", page.locator('[data-testid="delivered-banner"]').is_visible())
        es = evidence_state(page)
        c1001 = next(c for c in es["cases"] if c["qcId"] == 1001)
        check("交付事件仅一条且读数接受始终保留", len([e for e in c1001["events"] if e["type"] == "delivered"]) == 1 and c1001["readingAccepted"] is True)
        c1001_bf_events = [e["type"] for e in c1001["events"] if e["type"] == "backfill-submitted"]
        check("QC1001 补录提交事件仅一条（无对账重入重复）", len(c1001_bf_events) == 1, str([e["type"] for e in c1001["events"]]))
        page.screenshot(path=str(SHOT_DIR / "04-delivered-1001.png"))
        page.locator('[data-testid="usage-close"]').click()

        # ---------- 阶段 7：同名新溶液不能顶替旧瓶 ----------
        page.goto(f"{BASE}/solution", wait_until="networkidle")
        page.wait_for_selector('[data-testid="open-create"]')
        page.locator('[data-testid="open-create"]').click()
        page.wait_for_selector('[data-testid="create-modal"]:visible')
        page.fill('[data-testid="create-溶液名称"]', "硝酸盐标准溶液（旧瓶）")
        page.fill('[data-testid="create-配制浓度"]', "0.1000 mg/L")
        page.fill('[data-testid="create-配制日期"]', "2026-12-01")
        page.locator('[data-testid="submit-create"]').click()
        page.wait_for_timeout(800)
        check("同名新溶液登记成功（id 341）", entries_solution(page, 341) is not None and entries_solution(page, 341)["配制日期"] == "2026-12-01")
        page.reload(wait_until="networkidle")
        page.wait_for_selector('[data-testid="solution-desk"]')
        es = evidence_state(page)
        c1001 = next(c for c in es["cases"] if c["qcId"] == 1001)
        check("QC1001 仍绑定旧瓶 #340，不漂移到同名新瓶 #341", c1001["solutionId"] == 340 and c1001["backfill"]["solutionId"] == 340)
        card_text = page.locator('[data-testid="usage-case-card-1001"]').inner_text()
        check("面板提示同名新溶液 #341 不能替代旧瓶", "#341" in card_text and "同名新溶液" in card_text, card_text[:300])

        # ---------- 阶段 8：第二笔：拦截 → 合并补录+确认 → 重试幂等 → 认领交付 ----------
        page.goto(f"{BASE}/qc", wait_until="networkidle")
        page.wait_for_selector('[data-testid="usage-1002"]')
        page.locator('[data-testid="usage-1002"]').click()
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        check("QC1002 自动绑定 #339", page.locator('[data-testid="usage-solution-select"]').input_value() == "339")
        page.locator('[data-testid="submit-usage-confirm"]').click()
        alert = page.wait_for_selector('[data-testid="usage-block-alert"]:visible', timeout=5000)
        at = alert.inner_text()
        print("INFO QC1002 拦截告警:", at.replace("\n", " | ")[:400])
        check("QC1002 首次确认被拦截且定位到 USAGE-QC-1002",
              "USAGE-QC-1002" in at and "QC-LEGACY-02" in at and "SOL-OLD-339" in at, at[:300])
        page.locator('[data-testid="locate-original-pending"]').click()
        page.wait_for_timeout(500)
        # 重新打开，合并提交
        page.locator('[data-testid="open-usage-1002"]').click()
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        page.locator('[data-testid="usage-backfill-date"]').fill("2026-10-20")
        page.locator('[data-testid="usage-backfill-note"]').fill("合并提交：原始记录核对")
        page.screenshot(path=str(SHOT_DIR / "05-combined.png"))
        page.locator('[data-testid="submit-usage-confirm"]').click()
        page.wait_for_timeout(600)
        succ = page.locator('[data-testid="usage-success"]')
        check("合并提交成功（补录+用液确认同一次）", succ.count() == 1 and "用液确认已受理" in succ.inner_text(), succ.inner_text() if succ.count() else "no success")
        badge_txt = page.locator('[data-testid="case-status-badge"]').inner_text()
        check("QC1002 状态补证待认领", badge_txt == "补证待认领", badge_txt)
        # 模拟中断后重开（整页刷新）：已完成的补录/读数/待核必须都还在
        page.reload(wait_until="networkidle")
        page.wait_for_selector('[data-testid="qc-usage-desk"]')
        page.locator('[data-testid="open-usage-1002"]').click()
        page.wait_for_selector('[data-testid="usage-dialog"]:visible')
        es = evidence_state(page)
        bfs339 = [b for b in es["backfills"] if b["solutionId"] == 339]
        c1002 = next(c for c in es["cases"] if c["qcId"] == 1002)
        check("中断重开后补录记录未丢失（仅 BF-339-001）", len(bfs339) == 1 and bfs339[0]["id"] == "BF-339-001", f"n={len(bfs339)}")
        check("中断重开后事项仍为补证待认领且读数保留", c1002["status"] == "补证待认领" and c1002["readingAccepted"] is True)
        reopened_text = page.locator('[data-testid="usage-dialog"]').inner_text()
        check("重开后可见 26 天充分结论与既有补证", "26 天" in reopened_text and "BF-339-001" in reopened_text, reopened_text[:300])
        # 重试用液确认（日期已在旧瓶上，无需重复补录）：不得产生重复补录
        page.locator('[data-testid="submit-usage-confirm"]').click()
        page.wait_for_timeout(500)
        es = evidence_state(page)
        bfs339 = [b for b in es["backfills"] if b["solutionId"] == 339]
        c1002 = next(c for c in es["cases"] if c["qcId"] == 1002)
        check("重试确认不产生重复补录记录", len(bfs339) == 1, f"n={len(bfs339)}")
        check("补录提交事件仅一条", len([e for e in c1002["events"] if e["type"] == "backfill-submitted"]) == 1, str([e['type'] for e in c1002['events']]))
        check("已完成的读数接受仍在", c1002["readingAccepted"] is True)
        # 认领 + 交付
        page.locator('[data-testid="claim-verify"]').click()
        page.wait_for_timeout(400)
        page.locator('[data-testid="deliver-reading"]').click()
        page.wait_for_timeout(400)
        es = evidence_state(page)
        c1002 = next(c for c in es["cases"] if c["qcId"] == 1002)
        check("QC1002 最终已交付", c1002["status"] == "已交付", c1002["status"])

        # ---------- 阶段 9：检查入口最终只剩未补的 338 ----------
        page.goto(f"{BASE}/solution", wait_until="networkidle")
        page.get_by_role("button", name="检查标准溶液浓度有效期", exact=True).click()
        page.wait_for_timeout(400)
        badge = page.locator(".cross-status-badge").first.inner_text()
        missing_ids = page.evaluate("""() => {
            return Array.from(document.querySelectorAll('.cross-check-item'))
              .map(el => el.innerText)
              .filter(t => t.includes('缺少配制日期'))
              .map(t => t.slice(0, 60));
        }""")
        print("INFO 最终缺证检查项:", json.dumps(missing_ids, ensure_ascii=False))
        check("最终检查仅余 1 项缺证（#338）", "异常：1 项" in badge, badge)
        check("剩余缺证为 SOL-MISS-338", any("EDTA" in t or "SOL-MISS-338" in t or "标准溶液338号" in t for t in missing_ids), str(missing_ids))
        page.screenshot(path=str(SHOT_DIR / "06-final-check.png"))

        # ---------- 阶段 10：桌面宽度下主按钮位置不受影响（回归） ----------
        page.set_viewport_size({"width": 1280, "height": 900})
        page.goto(f"{BASE}/solution", wait_until="networkidle")
        page.wait_for_selector('[data-testid="row-340"]')
        page.locator('[data-testid="backfill-340"]').count()  # 340 已补录，按钮应消失
        check("已补录行不再显示补录按钮", page.locator('[data-testid="backfill-340"]').count() == 0)

        browser.close()

    failed = [r for r in results if not r[1]]
    print("\n==== E2E SUMMARY: %d/%d passed ====" % (len(results) - len(failed), len(results)))
    if failed:
        for name, _, detail in failed:
            print("FAILED:", name, "::", detail)
        sys.exit(1)


if __name__ == "__main__":
    try:
        main()
    except Exception:
        traceback.print_exc()
        sys.exit(2)
