"""服务端渲染的表格可以按页读成 total 和 items。"""

from __future__ import annotations

import time

import httpx
import pytest

from aip.connectors.base import ExecContext
from aip.connectors.declarative import DeclarativeConnector
from aip.libs.common.errors import ErrorCode, PlatformError

_HEAD = "<tr><th></th><th>序号</th><th>班次</th><th>工号</th><th>员工号</th><th>越文姓名</th><th>中文姓名</th><th>所属区域</th><th>操作</th></tr>"


def _page(*rows: str) -> str:
    body = "".join(
        "<tr><td></td><td>1</td><td>A</td><td>"
        + code
        + "</td><td>80000001</td><td>vn</td><td>cn</td><td>一区</td><td>编辑</td></tr>"
        for code in rows
    )
    return f"<html><table>{_HEAD}{body}</table></html>"


def _connector(max_pages: int = 5) -> DeclarativeConnector:
    return DeclarativeConnector(
        "repair",
        {
            "operations": [
                {
                    "operation": "operators",
                    "mode": "read",
                    "request": {"method": "GET", "path": "/index/user/classify.html"},
                    "response": {
                        "format": "html_table",
                        "columns": {
                            "id": "序号",
                            "classes": "班次",
                            "idcard": "工号",
                            "maso": "员工号",
                            "username": "越文姓名",
                            "username_vn": "中文姓名",
                            "area": "所属区域",
                        },
                        "page_param": "page",
                        "max_pages": max_pages,
                        "unique_by": "idcard",
                    },
                }
            ]
        },
    )


def _ctx(handler: httpx.MockTransport) -> ExecContext:
    return ExecContext(
        trace_id="t",
        deadline=time.monotonic() + 5,
        mode="live_read",
        http=lambda: httpx.AsyncClient(transport=handler, base_url="http://example.test"),
    )


@pytest.mark.asyncio
async def test_html_table_pages_return_total_and_details() -> None:
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        page = request.url.params["page"]
        seen.append(page)
        html = {"1": _page("10001", "10002"), "2": _page("10002", "10003"), "3": _page()}[page]
        return httpx.Response(200, text=html)

    result = await _connector().execute("operators", {}, _ctx(httpx.MockTransport(handler)))
    assert seen == ["1", "2", "3"]
    assert result.data["total"] == 3
    assert [row["idcard"] for row in result.data["items"]] == ["10001", "10002", "10003"]
    assert "操作" not in result.data["items"][0]
    assert set(result.data["items"][0]) == {"id", "classes", "idcard", "maso", "username", "username_vn", "area"}


@pytest.mark.asyncio
async def test_html_table_stops_when_page_cap_still_has_rows() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text=_page("10001"))

    with pytest.raises(PlatformError) as ei:
        await _connector(1).execute("operators", {}, _ctx(httpx.MockTransport(handler)))
    assert ei.value.code == ErrorCode.DOWNSTREAM_UNAVAILABLE


@pytest.mark.asyncio
async def test_json_mode_still_rejects_html() -> None:
    connector = DeclarativeConnector(
        "repair",
        {
            "operations": [
                {
                    "operation": "q",
                    "mode": "read",
                    "request": {"method": "GET", "path": "/index/user/classify.html"},
                    "response": {"data": "$"},
                }
            ]
        },
    )

    def handler(request: httpx.Request) -> httpx.Response:
        return httpx.Response(200, text="<html></html>")

    with pytest.raises(PlatformError) as ei:
        await connector.execute("q", {}, _ctx(httpx.MockTransport(handler)))
    assert ei.value.code == ErrorCode.DOWNSTREAM_UNAVAILABLE
