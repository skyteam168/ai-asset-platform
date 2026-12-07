"""只读库的表字段快照与列语义（编写期，不进入 MCP）。"""

from __future__ import annotations

import uuid
from typing import Any

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection

from aip.connectors.credentials import SecretStore
from aip.control_plane.conn import service as conn_svc
from aip.control_plane.conn.sql_templates import _instance, _out
from aip.control_plane.iam.authz import Actor
from aip.libs.common.errors import ErrorCode, PlatformError
from aip.libs.common.ids import new_id, utcnow
from aip.libs.dbclient.pool import open_connection

_PG_CATALOG = """
SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position
FROM information_schema.columns
WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
ORDER BY table_schema, table_name, ordinal_position
LIMIT 2001
"""

_MY_CATALOG = """
SELECT table_schema, table_name, column_name, data_type, is_nullable, ordinal_position
FROM information_schema.columns
WHERE table_schema = DATABASE()
ORDER BY table_name, ordinal_position
LIMIT 2001
"""

_MAX_COLUMNS = 2000


def _manage(actor: Actor) -> None:
    actor.require(actor.has("platform_admin") or actor.has("asset_developer"), "需要平台管理员或资产开发者")


async def _downstream(conn: AsyncConnection, secrets: SecretStore, instance_id: uuid.UUID) -> tuple[Any, str]:
    inst = await _instance(conn, instance_id)
    if not inst.get("system_connection_id"):
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "数据库实例未绑定连接")
    crow = await conn_svc.row(conn, inst["system_connection_id"])
    ref = crow.get("credential_ref")
    if not ref:
        raise PlatformError(ErrorCode.DOWNSTREAM_AUTH_EXPIRED, "数据库连接未配置 credential_ref")
    secret = await secrets.get(str(ref))
    user = secret.get("username") or secret.get("user")
    password = secret.get("password") or ""
    if not user:
        raise PlatformError(ErrorCode.DOWNSTREAM_AUTH_EXPIRED, "凭据缺少 username")
    raw = await open_connection(
        scheme=str(crow["scheme"]),
        base_url=str(crow["base_url"]),
        tls_mode=crow.get("tls_mode"),
        ca_pem=crow.get("ca_pem"),
        username=str(user),
        password=str(password),
        timeout_s=float(crow.get("connect_timeout_s") or 5),
    )
    return raw, str(crow["scheme"])


async def _read_columns(raw: Any, scheme: str) -> list[dict[str, Any]]:
    if scheme == "postgres":
        await raw.execute("SET statement_timeout = 5000")
        await raw.execute("SET default_transaction_read_only = on")
        rows = await raw.fetch(_PG_CATALOG)
        return [dict(r) for r in rows]
    async with raw.cursor() as cur:
        await cur.execute("SET SESSION TRANSACTION READ ONLY")
        await cur.execute("SET SESSION MAX_EXECUTION_TIME = 5000")
        await cur.execute("START TRANSACTION READ ONLY")
        try:
            await cur.execute(_MY_CATALOG)
            desc = [d[0] for d in (cur.description or [])]
            fetched = await cur.fetchall()
        finally:
            await cur.execute("ROLLBACK")
    return [dict(zip(desc, row, strict=True)) for row in fetched]


async def refresh_catalog(
    conn: AsyncConnection, actor: Actor, secrets: SecretStore, instance_id: uuid.UUID
) -> dict[str, Any]:
    _manage(actor)
    inst = await _instance(conn, instance_id)
    raw, scheme = await _downstream(conn, secrets, instance_id)
    try:
        fresh = await _read_columns(raw, scheme)
    finally:
        await raw.close()
    truncated = len(fresh) > _MAX_COLUMNS
    fresh = fresh[:_MAX_COLUMNS]
    old_rows = (
        await conn.execute(
            text(
                "SELECT id, table_schema, table_name, column_name, business_name, filterable, sensitive "
                "FROM conn.sql_catalog_column WHERE connector_instance_id = :iid"
            ),
            {"iid": instance_id},
        )
    ).mappings().all()
    old = {(r["table_schema"], r["table_name"], r["column_name"]): r for r in old_rows}
    seen: set[tuple[str, str, str]] = set()
    now = utcnow()
    for row in fresh:
        key = (str(row["table_schema"]), str(row["table_name"]), str(row["column_name"]))
        seen.add(key)
        nullable = str(row["is_nullable"]).upper() == "YES"
        prev = old.get(key)
        if prev is None:
            await conn.execute(
                text(
                    """
                    INSERT INTO conn.sql_catalog_column (
                      id, company_id, connector_instance_id, table_schema, table_name, column_name,
                      data_type, is_nullable, ordinal, business_name, filterable, sensitive,
                      created_at, updated_at
                    ) VALUES (
                      :id, :company_id, :iid, :schema, :table, :column,
                      :data_type, :nullable, :ordinal, '', false, false, :now, :now
                    )
                    """
                ),
                {
                    "id": new_id(),
                    "company_id": inst["company_id"],
                    "iid": instance_id,
                    "schema": key[0],
                    "table": key[1],
                    "column": key[2],
                    "data_type": str(row["data_type"]),
                    "nullable": nullable,
                    "ordinal": int(row["ordinal_position"] or 0),
                    "now": now,
                },
            )
        else:
            await conn.execute(
                text(
                    """
                    UPDATE conn.sql_catalog_column SET
                      data_type = :data_type, is_nullable = :nullable, ordinal = :ordinal, updated_at = :now
                    WHERE id = :id
                    """
                ),
                {
                    "id": prev["id"],
                    "data_type": str(row["data_type"]),
                    "nullable": nullable,
                    "ordinal": int(row["ordinal_position"] or 0),
                    "now": now,
                },
            )
    for key, prev in old.items():
        if key not in seen:
            await conn.execute(text("DELETE FROM conn.sql_catalog_column WHERE id = :id"), {"id": prev["id"]})
    return {"column_count": len(seen), "truncated": truncated}


async def list_catalog(conn: AsyncConnection, actor: Actor, instance_id: uuid.UUID) -> list[dict[str, Any]]:
    _manage(actor)
    await _instance(conn, instance_id)
    rows = (
        await conn.execute(
            text(
                "SELECT * FROM conn.sql_catalog_column WHERE connector_instance_id = :iid "
                "ORDER BY table_schema, table_name, ordinal, column_name"
            ),
            {"iid": instance_id},
        )
    ).mappings().all()
    return [_out(r) for r in rows]


async def update_note(
    conn: AsyncConnection, actor: Actor, column_id: uuid.UUID, body: dict[str, Any]
) -> dict[str, Any]:
    _manage(actor)
    name = str(body.get("business_name") or "").strip()
    if len(name) > 80:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "业务名不超过 80 字")
    await conn.execute(
        text(
            """
            UPDATE conn.sql_catalog_column SET
              business_name = :name, filterable = :filterable, sensitive = :sensitive, updated_at = :now
            WHERE id = :id
            """
        ),
        {
            "id": column_id,
            "name": name,
            "filterable": bool(body.get("filterable")),
            "sensitive": bool(body.get("sensitive")),
            "now": utcnow(),
        },
    )
    row = (
        await conn.execute(text("SELECT * FROM conn.sql_catalog_column WHERE id = :id"), {"id": column_id})
    ).mappings().first()
    if row is None:
        raise PlatformError(ErrorCode.NOT_FOUND, "字段不存在")
    return _out(row)
