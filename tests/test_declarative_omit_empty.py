"""空字符串筛选项：omit_empty 时不发给下游，未开启时保持原样。"""

from __future__ import annotations

import json
import time

import httpx
import pytest

from aip.connectors.base import ExecContext
from aip.connectors.declarative import DeclarativeConnector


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
