"""极简联动工作线的真实端到端测试：每个测试启动独立的演示服务与全新数据目录。

运行（在 app/ 目录）：
    pip install pytest playwright && playwright install chromium
    python -m pytest tests_e2e -q
"""
import os
import socket
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import pytest

APP = Path(__file__).resolve().parents[1]


@pytest.fixture()
def site(tmp_path):
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        port = s.getsockname()[1]
    env = {k: v for k, v in os.environ.items() if not k.startswith("CAREOPS_")}
    proc = subprocess.Popen(
        [sys.executable, str(APP / "scripts" / "start_taibao_demo.py"), "--port", str(port), "--data-dir", str(tmp_path / "data")],
        cwd=APP, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT,
    )
    origin = f"http://127.0.0.1:{port}"
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        for _ in range(240):
            try:
                with opener.open(origin + "/healthz", timeout=1):
                    break
            except Exception:
                if proc.poll() is not None:
                    raise RuntimeError("演示服务启动失败")
                time.sleep(0.25)
        else:
            raise RuntimeError("演示服务启动超时")
        yield origin
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=10)
        except subprocess.TimeoutExpired:
            proc.kill()


@pytest.fixture(scope="session")
def browser():
    from playwright.sync_api import sync_playwright
    with sync_playwright() as p:
        b = p.chromium.launch()
        yield b
        b.close()
