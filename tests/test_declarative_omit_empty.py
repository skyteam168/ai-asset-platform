"""空字符串筛选项：omit_empty 时不发给下游，未开启时保持原样。"""

from __future__ import annotations

import base64
import json
import time

import httpx
import pytest

from aip.connectors.base import ExecContext
from aip.connectors.declarative import DeclarativeConnector, _plan_check, _plan_where, _plan_where1
from aip.libs.common.errors import ErrorCode, PlatformError


def _ctx(transport: httpx.BaseTransport) -> ExecContext:
    return ExecContext(
        trace_id="t",
        deadline=time.monotonic() + 5,
        mode="live_read",
        http=lambda: httpx.AsyncClient(transport=transport, base_url="http://example.test"),
    )


def _connector(omit: bool) -> DeclarativeConnector:
    return DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {
                        "method": "POST",
                        "path": "/search",
                        "body": {
                            "fdrq": "{{ args.fdrq }}",
                            "styleno": "{{ args.styleno | default('') }}",
                            "skip": 1,
                        },
                        "omit_empty": omit,
                    },
                    "response": {
                        "success_when": "$.code == 200",
                        "data": "$",
                        "fields": {"total": "$.total", "items": "$.data"},
                    },
                }
            ]
        },
    )


@pytest.mark.asyncio
async def test_omit_empty_drops_blank_filters() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"code": 200, "total": 1, "data": []})

    await _connector(True).execute("q", {"fdrq": "2026-12-01"}, _ctx(httpx.MockTransport(handler)))
    assert seen["body"] == {"fdrq": "2026-12-01", "skip": 1}


@pytest.mark.asyncio
async def test_without_omit_empty_keeps_blank_filters() -> None:
    seen: dict[str, object] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["body"] = json.loads(request.content)
        return httpx.Response(200, json={"code": 200, "total": 0, "data": []})

    await _connector(False).execute("q", {"fdrq": "2026-12-01"}, _ctx(httpx.MockTransport(handler)))
    assert seen["body"] == {"fdrq": "2026-12-01", "styleno": "", "skip": 1}


@pytest.mark.asyncio
async def test_form_body_keeps_blank_fields() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["type"] = request.headers.get("content-type", "")
        seen["body"] = request.content.decode("utf-8")
        return httpx.Response(200, json={"total": 0, "rows": []})

    connector = DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {
                        "method": "POST",
                        "path": "/search",
                        "body_encoding": "form",
                        "body": {"Hyh": "{{ args.hyh }}", "Hh": "{{ args.hh | default('') }}"},
                    },
                    "response": {"data": "$", "fields": {"total": "$.total", "items": "$.rows"}},
                }
            ]
        },
    )
    await connector.execute("q", {"hyh": "NK1"}, _ctx(httpx.MockTransport(handler)))
    assert "application/x-www-form-urlencoded" in seen["type"]
    assert "Hyh=NK1" in seen["body"]
    assert "Hh=" in seen["body"]


@pytest.mark.asyncio
async def test_query_encodes_where_and_line_ids() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["zz"] = request.url.params["zz_id"]
        seen["where"] = request.url.params["where"]
        return httpx.Response(200, json={"code": 200, "responseBody": []})

    connector = DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {
                        "method": "GET",
                        "path": "/plans",
                        "query": {
                            "zz_id": "{{ args.zz_id | quoted_ids }}",
                            "where": "{{ (\"1=1 and a.hyh like '\" ~ (args.hyh | plain) ~ \"' and \") | b64 }}",
                        },
                    },
                    "response": {
                        "success_when": "$.code == 200",
                        "data": "$",
                        "fields": {"items": "$.responseBody"},
                    },
                }
            ]
        },
    )
    result = await connector.execute(
        "q",
        {"zz_id": "ZZ002000010001000100,ZZ002000010001000200", "hyh": "DA53226-A09BVN'; drop"},
        _ctx(httpx.MockTransport(handler)),
    )
    assert seen["zz"] == "'ZZ002000010001000100','ZZ002000010001000200'"
    decoded = base64.b64decode(seen["where"]).decode("utf-8")
    assert "a.hyh like 'DA53226-A09BVNdrop'" in decoded
    assert result.data == {"items": []}


@pytest.mark.asyncio
async def test_keep_blank_query_sends_empty_param() -> None:
    seen: dict[str, str] = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["raw"] = str(request.url)
        return httpx.Response(200, json={"code": 200, "responseBody": []})

    connector = DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {
                        "method": "GET",
                        "path": "/plans",
                        "keep_blank_query": True,
                        "query": {"cjZz_id": "", "check": "2"},
                    },
                    "response": {"data": "$", "fields": {"items": "$.responseBody"}},
                }
            ]
        },
    )
    await connector.execute("q", {}, _ctx(httpx.MockTransport(handler)))
    assert "cjZz_id=" in seen["raw"]


@pytest.mark.asyncio
async def test_quoted_ids_rejects_bad_values() -> None:
    connector = DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {
                        "method": "GET",
                        "path": "/plans",
                        "query": {"zz_id": "{{ args.zz_id | quoted_ids }}"},
                    },
                    "response": {"data": "$"},
                }
            ]
        },
    )
    with pytest.raises(PlatformError) as caught:
        await connector.execute("q", {"zz_id": "not-a-line"}, _ctx(httpx.MockTransport(lambda _r: httpx.Response(200))))
    assert caught.value.code == ErrorCode.INVALID_ARGUMENT


@pytest.mark.asyncio
async def test_wrap_items_projects_rows() -> None:
    connector = DeclarativeConnector(
        "t",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {"method": "GET", "path": "/orgs"},
                    "response": {
                        "success_when": "$.code == 200",
                        "data": "$.responseBody[*]",
                        "wrap": "items",
                        "fields": {"zz_id": "$.ZZ_ID", "name": "$.ZZ_NAME"},
                    },
                }
            ]
        },
    )

    def handler(_request: httpx.Request) -> httpx.Response:
        return httpx.Response(
            200,
            json={"code": 200, "responseBody": [{"ZZ_ID": "ZZ1", "ZZ_NAME": "A1-1", "ZZ_FZR": "hidden"}]},
        )

    result = await connector.execute("q", {}, _ctx(httpx.MockTransport(handler)))
    assert result.data == {"items": [{"zz_id": "ZZ1", "name": "A1-1"}]}


def test_plan_where_follows_the_screen() -> None:
    args = {
        "begin": "2026-12-10",
        "end": "2026-12-10",
        "zz_id": "ZZ002000010001000200",
        "hyh": "ab1",
        "done": "未完成",
        "craft": "1",
        "accessory": "1",
        "order_plan_no": "103",
        "style_code": "VS",
        "machine": "拷",
        "delivery_begin": "2026-12-16",
        "month_end": "2026-12-01",
        "finish_begin": "2026-12-11",
    }
    sql = base64.b64decode(_plan_where(args)).decode("utf-8")
    assert "a.hyh like 'AB1'" in sql
    assert "a.jh_wcrq is  null" in sql
    assert "a.ifgywc=1" in sql
    assert "a.ifflxd=1" in sql
    assert "ZB.order_plan_no like '103◇'" in sql
    assert "SUBSTR(ZB.CODE_CPLX, 5, 2) like 'VS◇'" in sql
    assert "ZB.mcn_type='拷'" in sql
    assert "c2.rq_zywc>=date_format('2026-12-16'" in sql
    assert "zb.ZYSCRQ<=date_format('2026-12-01'" in sql
    assert "a.EndTime>=date_format('2026-12-11 00:00:00'" in sql
    group = base64.b64decode(_plan_where1(args)).decode("utf-8")
    assert "jh.hyh like 'AB1'" in group
    assert "jh.jh_wcrq is  null" in group
    assert _plan_check({**args, "exact": "1"}) == "2"
    assert _plan_check({**args, "transfer": "1"}) == "1"
    with pytest.raises(PlatformError):
        _plan_where({"begin": "2026-12-10", "end": "2026-12-10"})
