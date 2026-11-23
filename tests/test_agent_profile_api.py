"""Agent Profile CRUD：同一消费方下拆垂直 Agent 授权。"""

from __future__ import annotations

import secrets

import httpx
import pytest

from aip.control_plane.app import create_app as create_cp
from aip.control_plane.db import Database
from aip.libs.common.config import get_settings
from iam_seed import PASSWORD, Seed, app_url

pytestmark = pytest.mark.infra
_ = get_settings()


@pytest.fixture
async def cp(seeded: Seed) -> httpx.AsyncClient:
    app = create_cp(db=Database(app_url()))
    return httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://api.aip.internal")


async def login(cp: httpx.AsyncClient, seed: Seed, name: str) -> dict[str, str]:
    r = await cp.post("/api/v1/auth/login", json={"login_name": name, "password": PASSWORD, "totp": seed.code(name)})
    assert r.status_code == 200, r.text
    return {"Authorization": f"Bearer {r.json()['session_token']}"}


@pytest.mark.asyncio
async def test_agent_profile_crud_and_scope(cp: httpx.AsyncClient, seeded: Seed) -> None:
    admin = await login(cp, seeded, "admin")
    c = await cp.post(
        "/api/v1/consumers",
        headers=admin,
        json={
            "client_id": f"va-{secrets.token_hex(3)}",
            "company_id": str(seeded.vn),
            "clearance_cap": 2,
        },
    )
    assert c.status_code == 201, c.text
    cid = c.json()["id"]

    bad = await cp.post(
        f"/api/v1/consumers/{cid}/agent-profiles",
        headers=admin,
        json={"name": "-bad"},
    )
    assert bad.status_code == 400

    created = await cp.post(
        f"/api/v1/consumers/{cid}/agent-profiles",
        headers=admin,
        json={"name": "finance_writer", "domain_ids": []},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    assert body["name"] == "finance_writer"
    assert body["consumer_id"] == cid
    pid = body["id"]

    dup = await cp.post(
        f"/api/v1/consumers/{cid}/agent-profiles",
        headers=admin,
        json={"name": "finance_writer"},
    )
    assert dup.status_code == 400

    listed = await cp.get(f"/api/v1/consumers/{cid}/agent-profiles", headers=admin)
    assert listed.status_code == 200
    names = {x["name"] for x in listed.json()["items"]}
    assert "finance_writer" in names

    denied = await cp.post(
        f"/api/v1/consumers/{cid}/agent-profiles",
        headers=await login(cp, seeded, "kh_admin"),
        json={"name": "other"},
    )
    # 他司：RLS 可能先 404，或 RBAC 403
    assert denied.status_code in (403, 404)

    ok_vn = await cp.post(
        f"/api/v1/consumers/{cid}/agent-profiles",
        headers=await login(cp, seeded, "vn_admin"),
        json={"name": "weaving"},
    )
    assert ok_vn.status_code == 201, ok_vn.text

    deleted = await cp.delete(f"/api/v1/consumers/{cid}/agent-profiles/{pid}", headers=admin)
    assert deleted.status_code == 204
    again = await cp.get(f"/api/v1/consumers/{cid}/agent-profiles", headers=admin)
    assert "finance_writer" not in {x["name"] for x in again.json()["items"]}
