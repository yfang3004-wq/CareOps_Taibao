"""两条真实联动链路 + 路由收纳 + 视觉无重叠。全部通过界面点击驱动真实 FastAPI 后端。"""
import re
from helpers import Api, request_id, as_user, assert_clean_layout, open_line, receipt, synced, view

FAULT = "灯不亮了"


def repair_row(page):
    return page.locator("li", has=page.locator(".r-title", has_text="报修：" + FAULT))


def test_elder_repair_to_family_chain(site, browser):
    page = open_line(browser, site)
    boss = open_line(browser, site)          # 管理者另开一个浏览器会话，只靠短轮询同步
    view(boss, "管理者")
    assert repair_row(boss).count() == 0

    # 1 长者报修：实心「我要参加」、边框「房间有东西坏了」，提交后出现四段进度
    view(page, "长者 · 家属")
    page.select_option("#res", "R001")
    page.locator(".elder h1", has_text="林素华").wait_for()
    assert page.locator(".elder .date").inner_text().count("月") == 1 and "周" in page.locator(".elder .date").inner_text()
    assert "primary" in page.get_by_role("button", name="我要参加").first.get_attribute("class")
    page.get_by_role("button", name="还有别的坏了").or_(page.get_by_role("button", name="房间有东西坏了")).click()
    page.get_by_role("button", name=FAULT).click()
    receipt(page, "已告诉管家")
    mine = page.locator(".elder .item", has_text=FAULT)
    assert mine.locator(".steps li").count() == 4
    assert mine.locator(".steps li.now").inner_text() == "已告诉管家"

    # 短轮询：管理者页面没有任何操作，报修自动浮出
    repair_row(boss).wait_for()

    # 2 护士站一键派单（发布最小维修信息 + 指派）
    view(page, "一线")
    as_user(page, "林护士长", "supervisor")
    repair_row(page).get_by_role("button", name="派给李建国").click()
    receipt(page, "已派给李建国")

    # 3 维修接单：只看到必要信息，看不到长者姓名
    as_user(page, "李建国", "maintenance")
    repair_row(page).get_by_role("button", name="接单").click()
    receipt(page, "已接单")
    assert "林素华" not in page.locator("main").inner_text()

    # 4 管理者催办：只写时间线和审计，流程状态不变
    api = Api(site, "admin")
    flow = next(f for f in api.get("/api/workflows")["items"] if f["resident_id"] == "R001" and f["status"] == "active" and f["repair_display_stage"] == "doing")
    before = api.get("/api/workflows/" + flow["id"])["item"]
    rev = api.revision()
    synced(boss, api)
    repair_row(boss).get_by_role("button", name="催办").click()
    receipt(boss, "已催办")
    after = api.get("/api/workflows/" + flow["id"])["item"]
    assert api.revision() == rev + 1
    assert {k: after[k] for k in ("status", "revision", "stage", "tasks")} == {k: before[k] for k in ("status", "revision", "stage", "tasks")}
    assert any(a["action"] == "line:urge" and a["entity_id"] == flow["id"] for a in api.get("/api/audit"))
    repair_row(boss).locator("button.r-main").click()
    assert "周院长催办了此事项" in repair_row(boss).locator(".tl li.urge").inner_text()

    # 维修端靠轮询看到催办，然后修好送验收
    repair_row(page).locator(".r-flag", has_text="周院长催办了此事项").wait_for()
    repair_row(page).get_by_role("button", name="修好了，送验收").click()
    page.fill("#f-text", "已更换灯泡，开关测试正常")
    page.get_by_role("button", name="送验收", exact=True).click()
    receipt(page, "已送验收")
    assert repair_row(page).get_by_role("button").count() == 0     # 本人不能自验

    # 5 跨人验收：护士站现场核对，管理者最终验收
    as_user(page, "林护士长", "supervisor")
    repair_row(page).get_by_role("button", name="核对无误").click()
    receipt(page, "已现场核对")
    assert repair_row(page).get_by_role("button").count() == 0     # 送审人不能做最终验收
    synced(boss, api)
    repair_row(boss).get_by_role("button", name="验收通过").click()
    receipt(boss, "验收通过")
    assert api.get("/api/workflows/" + flow["id"])["item"]["status"] == "closed"

    # 6 长者端显示修好了；家属端只看到脱敏进度，没有报修原文和人员姓名
    view(page, "长者 · 家属")
    page.select_option("#res", "R001")
    page.locator(".elder .item", has_text=FAULT).locator(".steps li.now", has_text="办好了").wait_for()
    done = page.locator('.family [data-family-repair="done"]')
    done.first.wait_for()
    family = page.locator(".family").inner_text()
    assert "已办结" in family and FAULT not in family and "李建国" not in family
    rows = api.get("/api/line/family-repairs?resident_id=R001")["items"]
    assert rows and all(set(r) == {"id", "date", "label", "closed_at", "stage_key", "stage_label", "step_index"} for r in rows)


def test_refusal_creates_handover_and_receiver_confirms(site, browser):
    page = open_line(browser, site)
    view(page, "一线")
    as_user(page, "张晓梅", "caregiver")
    task = page.locator("#todo li", has=page.get_by_role("button", name="老人暂不愿意")).first
    title = task.locator(".r-title").inner_text()
    elder, care = [x.strip() for x in title.split("·", 1)]
    api = Api(site, "supervisor")
    pending = lambda: [h for h in api.get("/api/nursing?mode=caregiver")["handovers"] if h["status"] == "待接收" and care in h["observation"]]
    assert not pending()

    # 行内「报异常」不跳离工作线，直接写入 observation_create
    task.get_by_role("button", name="报异常").click()
    page.fill("#f-text", "午后说左膝有点酸")
    page.get_by_role("button", name="报给护士站").click()
    receipt(page, "异常已报护士站")
    assert page.locator('main.page[data-view="front"]').count() == 1

    # 老人暂不愿意 → 自动生成交班；写交班不等于接班
    task = page.locator("#todo li", has=page.locator(".r-title", has_text=care))
    task.get_by_role("button", name="老人暂不愿意").click()
    receipt(page, "交班给林护士长 · 家属端已同步温和说明")
    page.locator("#wait li", has_text=care).locator(".r-state", has_text="等林护士长接班").wait_for()
    assert len(pending()) == 1

    # 家属端同步出现温和说明
    view(page, "长者 · 家属")
    page.select_option("#res", label=page.locator("#res option", has_text=elder.split()[0]).first.inner_text())
    page.locator(".family [data-deferred]", has_text=care).wait_for()
    assert "不会强行催促" in page.locator(".family [data-deferred]", has_text=care).inner_text()

    # 接班人首屏置顶「确认接班」，护士站同时看到新异常并可一键转医务
    view(page, "一线")
    as_user(page, "林护士长", "supervisor")
    first = page.locator("#todo li").first
    assert "接班" in first.locator(".r-title").inner_text()
    page.locator("#todo li", has_text="午后说左膝有点酸").get_by_role("button", name="转医务").click()
    receipt(page, "已转医务室")
    handover = page.locator("#todo li", has=page.locator(".r-sub", has_text=care))
    handover.get_by_role("button", name="确认接班").click()
    receipt(page, "已确认接班")
    assert not pending()
    got = [h for h in api.get("/api/nursing?mode=caregiver")["handovers"] if care in h["observation"]]
    assert got and got[0]["status"] == "已接收" and got[0]["accepted_at"]


def test_routes_legacy_and_layout(site, browser):
    # 默认首页是新版工作线，旧版 8 大模块完整保留在 /legacy，沿用同一登录
    page = open_line(browser, site)
    assert page.title() == "栖云颐养 · 今日工作线"
    for name in ("一线", "管理者", "长者 · 家属"):
        view(page, name)
        assert_clean_layout(page)
        if name == "一线":
            for label, user in (("李建国", "maintenance"), ("林护士长", "supervisor"), ("张晓梅", "caregiver")):
                as_user(page, label, user)
                assert_clean_layout(page)
    view(page, "管理者")
    page.locator("#stuck button.r-main").first.click()
    page.wait_for_selector(".tl")
    assert_clean_layout(page)
    width = page.evaluate("document.querySelector('.ph').getBoundingClientRect().width")
    assert 1040 <= width <= 1120
    page.get_by_role("button", name="全部模块").click()
    assert page.locator(".drawer li a").count() == 8
    page.locator(".drawer li a").first.click()
    page.wait_for_url(site + "/legacy")
    page.wait_for_selector("#app nav, #app aside, #app main")
    assert "工作台登录" not in page.locator("#app").inner_text()

    phone = open_line(browser, site, 390, 844)
    for name in ("一线", "管理者", "长者 · 家属"):
        view(phone, name)
        assert_clean_layout(phone)
    phone.get_by_role("group", name="切换手机").get_by_role("button", name="家属").click()
    assert phone.locator(".family").is_visible() and not phone.locator(".elder").is_visible()
    assert_clean_layout(phone)


def test_urge_is_guarded(site):
    boss, nurse = Api(site, "admin"), Api(site, "caregiver")
    flow = next(f for f in boss.get("/api/workflows")["items"] if f["kind"] == "maintenance" and f["status"] != "closed")
    body = {"request_id": request_id(), "expected_workspace_revision": boss.revision(), "target_type": "flow", "target_id": flow["id"]}
    assert nurse.post("/api/line/urge", body)["_status"] == 403                      # 一线不能催办
    assert boss.post("/api/line/urge", {**body, "expected_workspace_revision": body["expected_workspace_revision"] + 5})["_status"] == 409   # 乐观锁
    assert boss.post("/api/line/urge", {**body, "target_id": "WF-NOPE"})["_status"] == 404
    first = boss.post("/api/line/urge", body)
    assert first["ok"] and first["revision"] == body["expected_workspace_revision"] + 1
    again = boss.post("/api/line/urge", body)                                        # 同一请求编号幂等重放
    assert again["replayed"] and again["revision"] == first["revision"] and boss.revision() == first["revision"]
    assert len([u for u in boss.get("/api/line/urges")["items"] if u["target_id"] == flow["id"]]) == 1
    # 催办记录随工作区导出、不破坏旧接口
    assert boss.get("/api/departments")["revision"] == first["revision"]
    assert boss.get("/api/workflows/" + flow["id"])["item"]["status"] == flow["status"]


def test_baseline_samples_hidden_and_family_wording(site, browser):
    # 通用演示基线残留的样本流程不进新版工作线，/legacy 使用的旧接口保持原样
    api = Api(site, "admin")
    legacy = api.get("/api/workflows")["items"]
    line = api.get("/api/line/flows")["items"]
    assert any(re.match(r"\d{2}\s", i["title"]) for i in legacy)
    assert not any(re.match(r"\d{2}\s", i["title"]) for i in line)
    assert {i["id"] for i in legacy} - {i["id"] for i in line} == {f"WF-{n:05d}" for n in range(1, 12)}
    # 只按种子基线流程本身过滤：真实报修即使标题以两位数字开头也照常出现
    made = api.post("/api/commands", {"type": "start", "request_id": request_id(), "expected_workspace_revision": api.revision(), "data": {
        "template_id": "WFT-maintenance", "template_version": "1.0", "title": "12 号门锁卡住", "description": "公共连廊门锁卡住", "location": "示例机构旁连廊", "priority": "普通"}})
    assert any(i["title"] == "12 号门锁卡住" for i in api.get("/api/line/flows")["items"]), made
    page = open_line(browser, site)
    for name in ("一线", "管理者"):
        view(page, name)
        assert not [t for t in page.locator(".r-title").all_inner_texts() if re.search(r"(^|：|· )\d{2}\s", t) and "12 号门锁卡住" not in t]

    # 家属端：金额千分位；当日无计划照护时不显示 0 / 0
    view(page, "长者 · 家属")
    page.locator("#res").select_option("R001")
    page.locator("[data-no-plan]").wait_for()
    family = page.locator(".family").inner_text()
    assert "活力自理 · 今日暂无护理计划" in family and "0 / 0" not in family
    assert "7,800.00" in family and "7800.00" not in family
