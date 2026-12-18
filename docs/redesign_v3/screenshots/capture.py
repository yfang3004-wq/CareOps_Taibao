"""用 Playwright/Chromium 重新生成本目录全部截图：python capture.py（需 pip install playwright && playwright install chromium）。"""
import sys,pathlib
from playwright.sync_api import sync_playwright
root=pathlib.Path(__file__).resolve().parents[1]; out=root/'screenshots'
D=dict(width=1440,height=900); M=dict(width=390,height=844)
SHOTS=[('desktop_frontline',D,'role=frontline&staff=care'),('desktop_manager',D,'role=manager&open=f2'),('desktop_elder_family',D,'role=family&step=2'),
       ('mobile_elder',M,'role=family&who=elder'),('mobile_family',M,'role=family&who=family&step=4&do=decline:c1'),
       ('flow_1_elder_reported',M,'step=1&role=family&who=elder'),('flow_2_fix_accept',D,'step=1'),('flow_3_manager_overdue',D,'step=1&ff=60&role=manager'),('flow_4_manager_verify',D,'step=3'),('flow_5_family_result',D,'step=5&do=decline:c1')]
with sync_playwright() as p:
    b=p.chromium.launch()
    for k in 'ab':
        for name,vp,q in SHOTS:
            pg=b.new_page(viewport=vp,device_scale_factor=2 if vp is M else 1)
            pg.goto(f'file://{root}/prototypes/option_{k}.html?bare=1&{q}'); pg.wait_for_timeout(200)
            ov=pg.evaluate("document.documentElement.scrollWidth>innerWidth")
            pg.screenshot(path=str(out/f'{k}_{name}.png'),full_page=True)
            print(k,name,'HSCROLL!' if ov else 'ok'); pg.close()
    b.close()
