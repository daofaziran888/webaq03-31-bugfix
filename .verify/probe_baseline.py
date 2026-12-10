import json
from playwright.sync_api import sync_playwright

def build_entries():
    sols = []
    for i in range(1, 341):
        missing = i in (338, 339, 340)
        sols.append({
            "id": i, "status": "已确认", "pending": False, "abnormal": False,
            "溶液名称": f"标准溶液{i:03d}号",
            "配制浓度": "0.1000 mg/L",
            "配制日期": "" if missing else f"2026-{((i%11)+1):02d}-{((i%27)+1):02d}",
            "登记编号": f"SOL-{i:04d}",
            "负责人": "配制员", "生效版本": "v1", "附注": "生产用液台存量",
        })
    # make last one the named old bottle
    last = sols[-1]
    last["溶液名称"] = "硝酸盐标准溶液（旧瓶）"
    last["登记编号"] = "SOL-OLD-340"
    qc = [{
        "id": 1001, "status": "待确认", "pending": True, "abnormal": True,
        "质控编号": "QC-LEGACY-01", "标称值": "10.00", "实测值": "10.20",
        "质控日期": "2026-11-20", "所用溶液编号": "SOL-OLD-340",
        "登记编号": "QC-LEGACY-01", "负责人": "质控员", "生效版本": "v1", "附注": "旧瓶用液质控",
    }]
    review = [{
        "id": 9001, "status": "已确认", "pending": False, "abnormal": False,
        "分析编号": "QC-LEGACY-01", "复核结论": "质控读数已接受，偏差合格；用液资格待核",
        "复核人": "复核员乙", "登记编号": "REV-9001", "负责人": "复核员乙",
        "生效版本": "v1", "附注": "",
    }]
    return {"solution": sols, "qc": qc, "review": review}

with sync_playwright() as p:
    b = p.chromium.launch(executable_path="/usr/bin/chromium", args=["--no-sandbox"])
    pg = b.new_page(viewport={"width":390,"height":844})
    pg.goto("http://127.0.0.1:5173/solution", wait_until="networkidle")
    pg.evaluate("""(data) => {
        const raw = localStorage.getItem('lab-analysis-desk:entries');
        const cur = raw ? JSON.parse(raw) : {};
        for (const [k,v] of Object.entries(data)) cur[k] = v;
        localStorage.setItem('lab-analysis-desk:entries', JSON.stringify(cur));
    }""", build_entries())
    pg.reload(wait_until="networkidle")
    pg.wait_for_selector('[data-testid="row-340"]')
    info = pg.evaluate("""() => {
        const row = document.querySelector('[data-testid="row-340"]');
        const btn = row.querySelector('[data-testid="action-340-登记溶液"]');
        const r = btn.getBoundingClientRect();
        const rowR = row.getBoundingClientRect();
        return {
          scrollY: window.scrollY,
          btnViewportTop: r.top,
          btnDocTop: r.top + window.scrollY,
          rowDocTop: rowR.top + window.scrollY,
          docHeight: document.documentElement.scrollHeight,
          bodyScrollHeight: document.body.scrollHeight,
          rowHeight: rowR.height,
          openCreateDocTop: document.querySelector('[data-testid="open-create"]').getBoundingClientRect().top + window.scrollY,
        };
    }""")
    print(json.dumps(info, ensure_ascii=False, indent=2))
    # click the solution check action
    pg.get_by_role("button", name="检查标准溶液浓度有效期").click()
    pg.wait_for_timeout(500)
    badge = pg.locator('.cross-status-badge').first.inner_text()
    print("BADGE:", badge)
    print("CHECK ITEMS:", pg.locator('.cross-check-item').count())
    print(pg.locator('.cross-check-item').first.inner_text()[:400])
    b.close()
