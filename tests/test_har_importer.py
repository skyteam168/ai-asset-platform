"""H60：浏览器 HAR → 声明式 Connector / Tool 草稿（勾选落库）。"""

from __future__ import annotations

from pathlib import Path

import pytest

from aip.control_plane.db import Database, DbScope
from aip.control_plane.importer import har as har_mod
from aip.control_plane.importer.service import import_har
from aip.libs.common.errors import ErrorCode, PlatformError
from iam_seed import Seed, actor_for

ROOT = Path(__file__).resolve().parents[1]
SAMPLE = (ROOT / "tests" / "contracts" / "sample-api.har.json").read_text(encoding="utf-8")


def test_parse_har_skips_static_and_dedupes() -> None:
    doc = har_mod.load_har(SAMPLE)
    ops, warnings = har_mod.parse_operations(doc)
    names = {o["operation"] for o in ops}
    assert any("workorders" in n for n in names)
    assert any("report" in n for n in names)
    assert all(".js" not in (o["path"] or "") for o in ops)
    assert any("跳过" in w for w in warnings)


@pytest.mark.asyncio
async def test_import_har_preview_and_filter(db: Database, seeded: Seed) -> None:
    dev = await actor_for(db, seeded, "admin")
    async with db.tx(DbScope.system()) as conn:
        out = await import_har(
            conn,
            dev,
            document=SAMPLE,
            connector_name="mes_har01",
            domain="production",
            system="mes",
            persist=False,
        )
    assert len(out["tools"]) >= 2
    ops = {o["operation"] for o in out["connector_config"]["operations"]}
    pick = next(iter(ops))
    async with db.tx(DbScope.system()) as conn:
        filtered = await import_har(
            conn,
            dev,
            document=SAMPLE,
            connector_name="mes_har01",
            domain="production",
            system="mes",
            persist=False,
            include_operations=[pick],
        )
    assert len(filtered["tools"]) == 1
    assert filtered["connector_config"]["operations"][0]["operation"] == pick


@pytest.mark.asyncio
async def test_import_har_bad_include(db: Database, seeded: Seed) -> None:
    dev = await actor_for(db, seeded, "admin")
    async with db.tx(DbScope.system()) as conn:
        with pytest.raises(PlatformError) as ei:
            await import_har(
                conn,
                dev,
                document=SAMPLE,
                connector_name="mes_har01",
                include_operations=["no_such_op"],
            )
    assert ei.value.code == ErrorCode.INVALID_ARGUMENT
