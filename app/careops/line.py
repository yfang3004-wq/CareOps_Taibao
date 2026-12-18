"""极简联动工作线的两个轻量补充接口。

- 催办：只追加一条时间线记录、写审计并递增工作区 revision；不触碰任何流程、任务、
  交班或护理记录的状态，因此不改变既有状态机。
- 家属端居室报修进度：仅返回四段进度，不含报修原文、人员或健康信息。
"""
from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy import select, update

from . import policy
from .database import facilities, receipts, workspaces, utcnow
from .departments import seed
from .nursing_workbench import nursing_state, planned_tasks
from .portal import _four_stage_repair, list_portal_residents
from .security import REVIEWERS, actor, authenticate, digest, fail, log

URGE_LIMIT = 2000
TARGET_TYPES = {"flow", "nursing_task", "handover", "observation"}


def short_name(display_name: str) -> str:
    return display_name.split("（")[0].split("(")[0].strip() or display_name


def _baseline_flows() -> frozenset:
    """通用演示基线（fixtures/v03-synthetic-workspace.json）自带的流程：编号、主体编号、发起时间三者同时相符才算。"""
    try:
        base = json.loads((Path(__file__).resolve().parents[1] / "fixtures/v03-synthetic-workspace.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return frozenset()
    return frozenset((i.get("id"), i.get("subject_id"), i.get("started_at")) for i in base.get("flow", {}).get("instances", []))


BASELINE_FLOWS = _baseline_flows()


def baseline_sample(flow: dict) -> bool:
    return (flow.get("id"), flow.get("subject_id"), flow.get("started_at")) in BASELINE_FLOWS


def urge_rows(payload: dict) -> list[dict]:
    rows = payload.get("department_demo", {}).get("urges", [])
    return [r for r in rows if isinstance(r, dict)] if isinstance(rows, list) else []


def nursing_targets(user: dict, payload: dict, today: str) -> dict:
    """护理类催办目标 → 所属长者，仅保留本人单元范围内的长者（与护理工作台同口径）。"""
    state = seed(payload)
    n = nursing_state(state)
    visible = policy.visible_residents(user, payload)
    found = {("handover", h.get("handover_id")): h.get("resident_id") for h in payload.get("tables", {}).get("handovers", []) if h.get("facility_id") == user["facility_id"]}
    found.update({("observation", o["id"]): o.get("resident_id") for o in n["observations"]})
    found.update({("nursing_task", t["id"]): t.get("resident_id") for t in planned_tasks(payload, state, n, user["facility_id"], today)})
    return {k: v for k, v in found.items() if v in visible}


def target_exists(user: dict, payload: dict, target_type: str, target_id: str, today: str) -> bool:
    if target_type == "flow":
        policy.get_flow(user, payload, target_id)
        return True
    return (target_type, target_id) in nursing_targets(user, payload, today)


def visible_urges(user: dict, payload: dict, today: str) -> list[dict]:
    rows, out, targets = urge_rows(payload), [], None
    for row in rows:
        if row.get("target_type") == "flow":
            flow = next((i for i in payload["flow"]["instances"] if i["id"] == row.get("target_id")), None)
            ok = bool(flow) and policy.flow_visible(user, payload, flow)
        elif user["role"] in REVIEWERS | {"caregiver"}:
            if targets is None:
                targets = nursing_targets(user, payload, today)
            ok = (row.get("target_type"), row.get("target_id")) in targets
        else:
            ok = False
        if ok:
            out.append(row)
    return out


class UrgeBody(BaseModel):
    model_config = ConfigDict(extra="forbid")
    request_id: str = Field(pattern=r"^[A-Za-z0-9_.-]{12,70}$")
    expected_workspace_revision: int = Field(ge=0, strict=True)
    target_type: str = Field(pattern=r"^(flow|nursing_task|handover|observation)$")
    target_id: str = Field(min_length=1, max_length=80)


def install(app, db, get_ws, touch):

    @app.post("/api/line/urge")
    def urge(body: UrgeBody, request: Request):
        request_hash = digest({"line_urge": body.model_dump()})
        with db.write() as c:
            u, token = authenticate(c, request, True)
            if u["role"] not in REVIEWERS:
                fail(403, "只有管理者或主管可以催办")
            w = get_ws(c, u)
            receipt = c.execute(select(receipts).where(receipts.c.facility_id == u["facility_id"], receipts.c.request_id == body.request_id)).mappings().first()
            if receipt:
                if receipt["result"].get("cancelled"):
                    fail(409, "此请求已终止，请使用新请求编号")
                if receipt["user_id"] != u["id"] or receipt["digest"] != request_hash:
                    fail(409, "请求编号已被不同内容使用")
                touch(c, token)
                return {**receipt["result"], "replayed": True}
            if body.expected_workspace_revision != w["revision"]:
                fail(409, "工作区已更新，请刷新核对后再催办")
            f = c.execute(select(facilities).where(facilities.c.id == u["facility_id"])).mappings().one()
            at = datetime.now(ZoneInfo(f["timezone"])).isoformat(timespec="seconds")
            payload = w["payload"]
            if not target_exists(u, payload, body.target_type, body.target_id, at[:10]):
                fail(404, "催办对象不存在或不在授权范围内")
            demo = payload.get("department_demo")
            if not isinstance(demo, dict):
                demo = seed(payload)
            rows = urge_rows(payload)
            if len(rows) >= URGE_LIMIT:
                fail(409, "催办记录已达上限")
            row = {
                "id": "URGE-" + uuid4().hex[:12],
                "target_type": body.target_type,
                "target_id": body.target_id,
                "at": at,
                "actor": actor(u),
                "text": short_name(u["display_name"]) + "催办了此事项",
            }
            new = {**payload, "department_demo": {**demo, "urges": rows + [row]}}
            revision = w["revision"] + 1
            c.execute(update(workspaces).where(workspaces.c.facility_id == u["facility_id"]).values(payload=new, revision=revision, updated_at=utcnow()))
            result = {"ok": True, "revision": revision, "request_id": body.request_id, "urge": row}
            c.execute(receipts.insert().values(facility_id=u["facility_id"], request_id=body.request_id, user_id=u["id"], digest=request_hash, result=result))
            log(c, u, "line:urge", body.target_id, body.request_id, summary={"target_type": body.target_type, "workspace_revision": revision, "text": row["text"]})
            touch(c, token)
            return result

    @app.get("/api/line/flows")
    def flows(request: Request):
        with db.read() as c:
            u, _ = authenticate(c, request)
            w = get_ws(c, u)
            ws = w["payload"]
            items = [policy.summary(u, ws, i) for i in ws["flow"]["instances"] if policy.flow_visible(u, ws, i) and not baseline_sample(i)]
            return {"revision": w["revision"], "items": items}

    @app.get("/api/line/urges")
    def urges(request: Request):
        with db.read() as c:
            u, _ = authenticate(c, request)
            w = get_ws(c, u)
            f = c.execute(select(facilities).where(facilities.c.id == u["facility_id"])).mappings().one()
            today = datetime.now(ZoneInfo(f["timezone"])).date().isoformat()
            return {"revision": w["revision"], "items": visible_urges(u, w["payload"], today)}

    @app.get("/api/line/family-repairs")
    def family_repairs(request: Request, resident_id: str):
        with db.read() as c:
            u, _ = authenticate(c, request)
            if u["role"] not in REVIEWERS | {"caregiver"}:
                fail(403, "当前账号不能查看家属端投影")
            w = get_ws(c, u)
            payload = w["payload"]
            f = c.execute(select(facilities).where(facilities.c.id == u["facility_id"])).mappings().one()
            today = datetime.now(ZoneInfo(f["timezone"])).date().isoformat()
            resident = next((r for r in payload["tables"]["residents"] if r.get("resident_id") == resident_id and policy.resident_visible(u, r)), None)
            if not resident or not any(r["id"] == resident_id for r in list_portal_residents(payload, u["facility_id"], today)):
                fail(404, "未找到当前在院或保留床位的长者档案")
            tasks = {t["task_id"]: t for t in payload["tables"].get("tasks", [])}
            flows = {i["id"]: i for i in payload["flow"]["instances"] if i.get("kind") == "maintenance"}
            items = []
            for row in seed(payload)["rows"]["concierge"]:
                flow = flows.get(row.get("repair_flow_id", ""))
                if row.get("resident_id") != resident_id or not flow:
                    continue
                stage = _four_stage_repair({**flow, "tasks": [tasks.get(s.get("task_id"), {}) for s in flow.get("steps", [])]})
                items.append({"id": row["id"], "date": row.get("date", ""), "label": "居室报修", "closed_at": flow.get("closed_at", ""), **stage})
            items.sort(key=lambda x: (x["date"], x["id"]), reverse=True)
            return {"revision": w["revision"], "items": items}
