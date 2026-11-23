"""组织 CSV 导入 + 用户导入绑定 external_id（集团 OSS / OIDC）。"""

from __future__ import annotations

import uuid

import pytest
from sqlalchemy import select

from aip.control_plane.db import Database, DbScope
from aip.control_plane.iam import external_login as ext
from aip.control_plane.iam import orgs, tables as t, users
from iam_seed import Seed, actor_for

pytestmark = pytest.mark.infra


async def test_import_orgs_creates_department(db: Database, seeded: Seed) -> None:
    vn = await actor_for(db, seeded, "vn_admin")
    csv_text = (
        "type,code,name,parent_code,default_clearance\n"
        "department,VN-WH-TEST,仓储测试部,VN01,2\n"
        "team,VN-WH-TEST-A,一组,VN-WH-TEST,\n"
    )
    async with db.tx(vn.db_scope()) as conn:
        dry = await orgs.import_orgs_csv(conn, vn, csv_text, dry_run=True)
        assert dry.created == 2, dry.errors
        assert dry.errors == []
        real = await orgs.import_orgs_csv(conn, vn, csv_text, dry_run=False)
        assert real.created == 2, real.errors
        again = await orgs.import_orgs_csv(conn, vn, csv_text, dry_run=False)
        assert again.unchanged == 2
        dept = (
            await conn.execute(select(t.org_unit).where(t.org_unit.c.code == "VN-WH-TEST"))
        ).mappings().first()
        assert dept is not None
        assert dept["type"] == "department"
        assert dept["name"] == "仓储测试部"


async def test_import_users_binds_external_id(db: Database, seeded: Seed) -> None:
    vn = await actor_for(db, seeded, "vn_admin")
    emp = f"E-OSS-{uuid.uuid4().hex[:8]}"
    csv_text = (
        "display_name,employee_no,home_org_code,email,external_provider,external_id\n"
        f"OSS User,{emp},VN01,oss@example.com,oidc,oss-sub-{emp}\n"
    )
    async with db.tx(vn.db_scope()) as conn:
        res = await users.import_users_csv(conn, vn, csv_text, dry_run=False)
        assert res.created == 1, res.errors
        assert res.errors == []
        uid = (
            await conn.execute(select(t.iam_user.c.id).where(t.iam_user.c.employee_no == emp))
        ).scalar_one()
        bound = await ext.resolve_user_id(conn, "oidc", f"oss-sub-{emp}")
        assert bound == uuid.UUID(str(uid))
        again = await users.import_users_csv(conn, vn, csv_text, dry_run=False)
        assert again.created == 0
        assert again.updated == 1
