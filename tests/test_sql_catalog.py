"""数据库编写台：读表结构、参数行生成模板、定稿成 Tool 草稿。"""

from __future__ import annotations

import datetime as dt
import uuid

import httpx
import pytest
from sqlalchemy import text

from aip.connectors.credentials import MemorySecretStore
from aip.control_plane.app import create_app as create_cp
from aip.control_plane.conn import service as conn_svc
from aip.control_plane.db import Database, DbScope
from aip.libs.common.ids import utcnow
from iam_seed import PASSWORD, Seed, actor_for


async def _instance(db: Database, seeded: Seed) -> uuid.UUID:
    dev = await actor_for(db, seeded, "admin")
    expires = (utcnow() + dt.timedelta(days=30)).isoformat()
    async with db.tx(DbScope.system()) as conn:
        cid = await conn_svc.create_connection(
            conn,
            dev,
            company_id=seeded.vn,
            data={
                "system_key": "erp_catalog",
                "env": "test",
                "base_url": "postgres://127.0.0.1:55432/aip",
                "scheme": "postgres",
                "tls_mode": "insecure",
                "credential_ref": "kv/data/sql/erp_ro",
                "transport_exception_reason": "dev sql catalog",
                "transport_exception_expires_at": expires,
            },
        )
        await conn.execute(
            text("UPDATE conn.system_connection SET status='active' WHERE id=:id"),
            {"id": cid},
        )
        return await conn_svc.create_connector_instance(
            conn, dev, name="erp_catalog", kind="sql_readonly", connection_id=cid, config={}
        )


def _app(db: Database) -> object:
    app = create_cp(db)
    app.state.secrets = MemorySecretStore({"kv/data/sql/erp_ro": {"username": "aip", "password": "aip-dev-only"}})
    return app


async def _login(cp: httpx.AsyncClient, seeded: Seed) -> dict[str, str]:
    login = await cp.post(
        "/api/v1/auth/login",
        json={"login_name": "admin", "password": PASSWORD, "totp": seeded.code("admin")},
    )
    assert login.status_code == 200, login.text
    return {"Authorization": f"Bearer {login.json()['session_token']}"}


@pytest.mark.asyncio
async def test_refresh_catalog_keeps_column_notes(db: Database, seeded: Seed) -> None:
    iid = await _instance(db, seeded)
    app = _app(db)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://cp") as cp:
        h = await _login(cp, seeded)
        refreshed = await cp.post(f"/api/v1/connector-instances/{iid}/sql-catalog/refresh", headers=h)
        assert refreshed.status_code == 200, refreshed.text
        assert refreshed.json()["column_count"] >= 1
        listed = await cp.get(f"/api/v1/connector-instances/{iid}/sql-catalog", headers=h)
        assert listed.status_code == 200, listed.text
        hit = next(
            x
            for x in listed.json()["items"]
            if x["table_schema"] == "conn" and x["table_name"] == "system_connection" and x["column_name"] == "system_key"
        )
        noted = await cp.put(
            f"/api/v1/sql-catalog/{hit['id']}",
            headers=h,
            json={"business_name": "系统标识", "filterable": True, "sensitive": False},
        )
        assert noted.status_code == 200, noted.text
        assert noted.json()["business_name"] == "系统标识"
        again = await cp.post(f"/api/v1/connector-instances/{iid}/sql-catalog/refresh", headers=h)
        assert again.status_code == 200, again.text
        listed2 = await cp.get(f"/api/v1/connector-instances/{iid}/sql-catalog", headers=h)
        hit2 = next(
            x
            for x in listed2.json()["items"]
            if x["table_schema"] == "conn" and x["table_name"] == "system_connection" and x["column_name"] == "system_key"
        )
        assert hit2["business_name"] == "系统标识"
        assert hit2["filterable"] is True


@pytest.mark.asyncio
async def test_template_from_param_rows_promotes_tool(db: Database, seeded: Seed) -> None:
    iid = await _instance(db, seeded)
    app = _app(db)
    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="https://cp") as cp:
        h = await _login(cp, seeded)
        created = await cp.post(
            f"/api/v1/connector-instances/{iid}/sql-templates",
            headers=h,
            json={
                "template_key": "plant_count",
                "engine": "postgres",
                "statement": "SELECT COUNT(*) AS n FROM conn.system_connection WHERE system_key = :system_key",
                "params": [{"name": "system_key", "type": "string"}],
                "max_rows": 10,
                "explain_cost_cap": 1_000_000,
            },
        )
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["param_schema"]["properties"]["system_key"]["type"] == "string"
        tid = body["id"]
        tried = await cp.post(
            f"/api/v1/sql-templates/{tid}/try",
            headers=h,
            json={"params": {"system_key": "erp_catalog"}},
        )
        assert tried.status_code == 200, tried.text
        assert tried.json()["row_count"] == 1
        promoted = await cp.post(
            f"/api/v1/sql-templates/{tid}/promote",
            headers=h,
            json={
                "domain": "production",
                "system": "erp",
                "title": "按系统标识计数",
                "description": "按系统标识统计连接数量，供编写台定稿后生成只读工具。",
            },
        )
        assert promoted.status_code == 201, promoted.text
        draft = promoted.json()["drafts"][0]
        assert draft["capability_id"] == "production.erp.plant_count"
        assert draft["state"] == "draft"
