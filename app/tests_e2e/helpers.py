import json
import urllib.error
import urllib.request
import uuid
from http.cookiejar import CookieJar


class Api:
    """以真实演示账号直接调用后端，用于核对界面操作确实落库。"""

    def __init__(self, origin, username):
        self.origin = origin
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(CookieJar()), urllib.request.ProxyHandler({}))
        self.csrf = ""
        self.csrf = self.post("/api/auth/demo-switch", {"username": username})["csrf"]

    def call(self, method, path, body=None):
        headers = {"Origin": self.origin, "Content-Type": "application/json", "X-CSRF-Token": self.csrf}
        req = urllib.request.Request(self.origin + path, data=None if body is None else json.dumps(body).encode(), headers=headers, method=method)
        try:
            with self.opener.open(req) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            return {"_status": e.code, **json.loads(e.read() or b"{}")}

    def get(self, path):
        return self.call("GET", path)

    def post(self, path, body):
        return self.call("POST", path, body)

    def revision(self):
        return self.get("/api/line/urges")["revision"]


def request_id():
    return "e2e-" + uuid.uuid4().hex[:20]


def open_line(browser, origin, width=1440, height=900):
    ctx = browser.new_context(viewport={"width": width, "height": height}, locale="zh-CN")
    page = ctx.new_page()
    page.set_default_timeout(15000)
    page.goto(origin + "/")
    page.wait_for_selector("main.page")
    return page


def view(page, name):
    page.get_by_role("navigation", name="视角").get_by_role("button", name=name, exact=True).click()
    page.wait_for_selector(f'main.page[data-view="{ {"一线": "front", "管理者": "manager", "长者 · 家属": "home"}[name] }"]')


def as_user(page, label, username):
    page.locator(".who").get_by_role("button", name=label).click()
    page.wait_for_selector(f'main.page[data-user="{username}"]')


def receipt(page, text):
    try:
        page.locator("#receipt", has_text=text).wait_for()
    except Exception as e:
        raise AssertionError(f"期待回执「{text}」，实际为「{page.locator('#receipt').text_content()}」") from e


def assert_clean_layout(page):
    """视觉无重叠检查：无横向滚动；每一行内的时间、正文、动作互不相交；动作按钮互不相交。"""
    problems = page.evaluate(
        """() => {
          const out = [];
          if (document.documentElement.scrollWidth > window.innerWidth + 1) out.push('横向滚动 ' + document.documentElement.scrollWidth);
          const hit = (a, b) => a.width && b.width && a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1;
          const check = (els, what) => { const r = els.map(e => e.getBoundingClientRect()); for (let i = 0; i < r.length; i++) for (let j = i + 1; j < r.length; j++) if (hit(r[i], r[j])) out.push(what + '：' + els[i].textContent.trim().slice(0, 20) + ' × ' + els[j].textContent.trim().slice(0, 20)); };
          for (const row of document.querySelectorAll('.row')) { check([...row.children], '行内重叠'); check([...row.querySelectorAll('.r-act > *')], '按钮重叠'); }
          check([...document.querySelectorAll('.top > *, .views > *')].filter(e => !e.classList.contains('views')), '顶栏重叠');
          for (const col of document.querySelectorAll('.col')) check([...col.querySelectorAll(':scope > *')], '手机列重叠');
          for (const e of document.querySelectorAll('.b, .r-title, .r-time')) { const r = e.getBoundingClientRect(); if (r.width && (r.right > window.innerWidth + 1 || r.left < -1)) out.push('越出视口：' + e.textContent.trim().slice(0, 20)); }
          return out;
        }"""
    )
    assert not problems, problems


def synced(page, api):
    """等另一个浏览器会话通过短轮询追上后端最新 revision。"""
    page.wait_for_selector(f'main.page[data-rev="{api.revision()}"]')
