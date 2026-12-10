#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""快速视觉/冒烟：1) 新样式的检查结果；2) 全新浏览器配置（默认种子）各页面无报错。"""
import sys
from playwright.sync_api import sync_playwright

sys.path.insert(0, "/workspace/.verify")
from e2e_scenario import build_storage  # noqa: E402

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    # --- 1) 带场景数据的检查结果截图（桌面宽度，便于看样式） ---
    ctx = b.new_context(viewport={"width": 1280, "height": 900}, locale="zh-CN")
    pg = ctx.new_page()
    errors = []
    pg.on("pageerror", lambda e: errors.append(str(e)))
    pg.goto("http://127.0.0.1:5173/", wait_until="networkidle")
    pg.evaluate("""(data) => {
        const raw = localStorage.getItem('lab-analysis-desk:entries');
        const cur = raw ? JSON.parse(raw) : {};
        for (const [k,v] of Object.entries(data)) cur[k] = v;
        localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(cur));
        localStorage.removeItem('lab-analysis-desk:solution-usage-v1');
    }""", build_storage())
    pg.goto("http://127.0.0.1:5173/solution", wait_until="networkidle")
    pg.get_by_role("button", name="检查标准溶液浓度有效期", exact=True).click()
    pg.wait_for_timeout(400)
    pg.locator("[data-testid='cross-panel']").screenshot(path="/workspace/.verify/shots/07-cross-styled.png")
    # 移动端补录弹窗最终样式
    pg.set_viewport_size({"width": 390, "height": 844})
    pg.goto("http://127.0.0.1:5173/solution", wait_until="networkidle")
    pg.wait_for_selector("[data-testid='backfill-340']")
    pg.locator("[data-testid='backfill-340']").click()
    pg.wait_for_selector("[data-testid='backfill-dialog']:visible")
    pg.wait_for_timeout(300)
    pg.screenshot(path="/workspace/.verify/shots/08-backfill-final.png")
    ctx.close()

    # --- 2) 全新配置（默认种子）冒烟 ---
    ctx2 = b.new_context(viewport={"width": 390, "height": 844}, locale="zh-CN")
    pg2 = ctx2.new_page()
    errs2 = []
    pg2.on("pageerror", lambda e: errs2.append(str(e)))
    for path in ["/", "/solution", "/qc", "/review", "/sample"]:
        pg2.goto(f"http://127.0.0.1:5173{path}", wait_until="networkidle")
        pg2.wait_for_timeout(200)
    # 默认种子下点一次溶液检查（含 1 条 90 天前已确认溶液，应正常返回）
    pg2.goto("http://127.0.0.1:5173/solution", wait_until="networkidle")
    pg2.get_by_role("button", name="检查标准溶液浓度有效期", exact=True).click()
    pg2.wait_for_timeout(300)
    badge = pg2.locator(".cross-status-badge").first.inner_text()
    print("FRESH_DEFAULT_SOLUTION_BADGE:", badge)
    print("PAGE_ERRORS:", errs2)
    ctx2.close()
    b.close()
print("SHOT_SMOKE_OK")
