"""Phase 2 真实运行态截图：先用全新数据目录启动演示服务，再运行
    python docs/redesign_v3/screenshots/phase2/capture.py http://127.0.0.1:8770
所有画面都来自真实后端数据，截图过程通过界面点击走了一遍报修与照护联动。"""
import sys
from pathlib import Path
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parents[4] / "app" / "tests_e2e"))
from helpers import as_user, open_line, receipt, view  # noqa: E402

origin = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8770"
out = Path(__file__).parent


def shot(page, name, full=True):
    page.wait_for_timeout(250)
    page.screenshot(path=str(out / f"{name}.png"), full_page=full)


with sync_playwright() as p:
    b = p.chromium.launch()
    d = open_line(b, origin)
    row = lambda pg: pg.locator("li", has=pg.locator(".r-title", has_text="报修：灯不亮了"))

    view(d, "长者 · 家属"); d.select_option("#res", "R001")
    d.locator(".elder h1", has_text="林素华").wait_for()
    shot(d, "desktop_01_elder_family_before")
    d.get_by_role("button", name="还有别的坏了").or_(d.get_by_role("button", name="房间有东西坏了")).click()
    d.get_by_role("button", name="灯不亮了").click(); receipt(d, "已告诉管家")
    shot(d, "desktop_02_elder_reported_receipt", full=False)

    view(d, "一线"); as_user(d, "林护士长", "supervisor")
    shot(d, "desktop_03_frontline_supervisor")
    row(d).get_by_role("button", name="派给李建国").click(); receipt(d, "已派给李建国")
    as_user(d, "李建国", "maintenance")
    row(d).get_by_role("button", name="接单").click(); receipt(d, "已接单")
    shot(d, "desktop_04_frontline_maintenance_receipt", full=False)

    as_user(d, "张晓梅", "caregiver")
    shot(d, "desktop_05_frontline_caregiver")
    d.locator("#todo li").get_by_role("button", name="报异常").first.click()
    shot(d, "desktop_06_inline_observation_form", full=False)
    d.get_by_role("button", name="取消").first.click()
    d.locator("#todo li").get_by_role("button", name="老人暂不愿意").last.click(); receipt(d, "交班给林护士长")
    shot(d, "desktop_07_refusal_auto_handover_receipt", full=False)
    as_user(d, "林护士长", "supervisor")
    shot(d, "desktop_08_handover_pinned_confirm", full=False)

    view(d, "管理者")
    row(d).get_by_role("button", name="催办").click(); receipt(d, "已催办")
    row(d).locator("button.r-main").click(); d.wait_for_selector(".tl")
    shot(d, "desktop_09_manager_urge_timeline")
    d.get_by_role("button", name="全部模块").click()
    shot(d, "desktop_10_all_modules_drawer", full=False)
    d.keyboard.press("Escape")
    view(d, "长者 · 家属"); d.select_option("#res", "R001")
    d.locator(".elder h1", has_text="林素华").wait_for()
    shot(d, "desktop_11_elder_family_progress")
    d.goto(origin + "/legacy"); d.wait_for_timeout(1500)
    shot(d, "desktop_12_legacy_modules", full=False)

    m = open_line(b, origin, 390, 844)
    view(m, "长者 · 家属"); m.select_option("#res", "R001")
    m.locator(".elder h1", has_text="林素华").wait_for()
    shot(m, "mobile_1_elder")
    m.get_by_role("group", name="切换手机").get_by_role("button", name="家属").click()
    shot(m, "mobile_2_family")
    view(m, "一线"); as_user(m, "李建国", "maintenance"); shot(m, "mobile_3_frontline_maintenance")
    as_user(m, "林护士长", "supervisor"); shot(m, "mobile_4_frontline_supervisor")
    view(m, "管理者"); shot(m, "mobile_5_manager")
    b.close()
print("ok")
