"""声明式 REST Connector（architecture.md 9.1）：YAML / JSON 映射，无代码覆盖大多数 REST 接口。

- 模板：沙箱化 Jinja2（不可变沙箱，只开放白名单过滤器），值统一做 URL / 头部编码；
- 响应：JSONPath 取数与字段映射；success_when 判定业务成功（HTTP 200 但业务码失败 → 失败）；errors 映射业务码。
"""

from __future__ import annotations

import base64
import json
import re
from html.parser import HTMLParser
from typing import Any

import httpx
from jinja2 import StrictUndefined, TemplateError, Undefined
from jinja2.sandbox import ImmutableSandboxedEnvironment

from aip.connectors.base import ConnectorResult, ExecContext, ReconcileResult, http_status_error
from aip.connectors.credentials import CredentialManager
from aip.connectors.jsonpath import find, first
from aip.libs.common.errors import ErrorCode, PlatformError
from aip.libs.httpclient import map_error

_EXPR = re.compile(r"^\s*(\$[^\s=!]*)\s*(==|!=)\s*(.+?)\s*$")
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_ZZ_ID = re.compile(r"ZZ[0-9]+")
_PLAIN = re.compile(r"[^0-9A-Za-z\u4e00-\u9fff._-]")
_SPACE = re.compile(r"\s+")
_MAX_IDS = 40
_MAX_HTML_PAGES = 40


def _day(value: Any) -> str:
    text = str(value).strip()
    if _DAY.fullmatch(text) is None:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "日期格式应为 yyyy-MM-dd")
    return text


def _plain(value: Any) -> str:
    """去掉会打断 SQL 字面量的字符，只留下编号里会出现的文字。"""
    return _PLAIN.sub("", str(value))


def _b64(value: Any) -> str:
    return base64.b64encode(str(value).encode("utf-8")).decode("ascii")


def _quoted_ids(value: Any) -> str:
    if isinstance(value, Undefined) or value is None or str(value).strip() == "":
        return ""
    parts = [part.strip() for part in str(value).split(",") if part.strip()]
    if len(parts) > _MAX_IDS:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, f"编号一次最多 {_MAX_IDS} 个")
    if any(_ZZ_ID.fullmatch(part) is None for part in parts):
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "编号格式不正确")
    return ",".join(f"'{part}'" for part in parts)


def _flag(value: Any) -> bool:
    return str(value or "").strip().lower() in {"1", "true", "yes", "y"}


def _plan_args(value: Any) -> dict[str, Any]:
    if isinstance(value, Undefined) or not isinstance(value, dict):
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "查询参数不正确")
    return value


def _org_chosen(args: dict[str, Any]) -> None:
    if not str(args.get("zz_id") or "").strip() and not str(args.get("cj_zz_id") or "").strip():
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "流水线或车间至少填一个")


def _plan_where(value: Any) -> str:
    args = _plan_args(value)
    _org_chosen(args)
    exact = _flag(args.get("exact"))
    chunks = ["1=1 and "]
    hyh = _plain(args.get("hyh") or "").upper()
    hh = _plain(args.get("hh") or "").upper()
    poh = _plain(args.get("poh") or "")
    if hyh:
        op = "=" if exact else "like"
        chunks.append(f" a.hyh {op} '{hyh}' and ")
    if hh:
        op = "=" if exact else "like"
        chunks.append(f" a.hh {op} '{hh}' and ")
    if poh:
        op = "=" if exact else "like"
        chunks.append(f" a.poh {op} '{poh}' and ")
    order_no = _plain(args.get("order_plan_no") or "")
    if order_no:
        if exact:
            chunks.append(f" ZB.order_plan_no = '{order_no}' and ")
        else:
            chunks.append(f" ZB.order_plan_no like '{order_no}◇' and ")
    chunks.extend(_plan_span("a.Begintime", args.get("begin"), args.get("end"), timed=True))
    chunks.extend(_plan_span("a.EndTime", args.get("finish_begin"), args.get("finish_end"), timed=True))
    chunks.extend(_plan_span("c2.rq_zywc", args.get("delivery_begin"), args.get("delivery_end"), timed=False))
    chunks.extend(_plan_span("zb.ZYSCRQ", args.get("month_begin"), args.get("month_end"), timed=False))
    style = _plain(args.get("style_code") or "")
    if style:
        if exact:
            chunks.append(f" SUBSTR(ZB.CODE_CPLX, 5, 2) = '{style}' and ")
        else:
            chunks.append(f" SUBSTR(ZB.CODE_CPLX, 5, 2) like '{style}◇' and ")
    done = str(args.get("done") or "").strip()
    if done == "未完成":
        chunks.append(" a.jh_wcrq is  null and ")
    elif done == "已完成":
        chunks.append(" a.jh_wcrq is not null and ")
    elif done not in ("", "全部"):
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "完成标志应为 未完成、已完成 或 全部")
    if _flag(args.get("craft")):
        chunks.append("  a.ifgywc=1 and ")
    if _flag(args.get("accessory")):
        chunks.append("  a.ifflxd=1 and ")
    machine = _plain(args.get("machine") or "")
    if machine:
        chunks.append(f"  ZB.mcn_type='{machine}' and ")
    return _b64("".join(chunks))


def _plan_where1(value: Any) -> str:
    args = _plan_args(value)
    _org_chosen(args)
    transfer = _flag(args.get("transfer"))
    chunks = [" "]
    if not transfer:
        for key, column in (("hyh", "jh.hyh"), ("hh", "jh.hh"), ("poh", "jh.poh")):
            text = _plain(args.get(key) or "")
            if key in ("hyh", "hh"):
                text = text.upper()
            if text:
                chunks.append(f" {column} like '{text}' and ")
    if transfer:
        chunks.extend(_plan_min("jh.begintime", args.get("begin"), args.get("end")))
        chunks.extend(_plan_min("jh.EndTime", args.get("finish_begin"), args.get("finish_end")))
    else:
        chunks.extend(_plan_span("jh.Begintime", args.get("begin"), args.get("end"), timed=True))
        chunks.extend(_plan_span("jh.EndTime", args.get("finish_begin"), args.get("finish_end"), timed=True))
        done = str(args.get("done") or "").strip()
        if done == "未完成":
            chunks.append(" jh.jh_wcrq is  null and ")
        elif done == "已完成":
            chunks.append(" jh.jh_wcrq is not null and ")
    return _b64("".join(chunks))


def _plan_check(value: Any) -> str:
    args = _plan_args(value)
    if _flag(args.get("exact")):
        return "2"
    if _flag(args.get("transfer")):
        return "1"
    return "0"


def _plan_span(field: str, start: Any, end: Any, *, timed: bool) -> list[str]:
    fmt = "'◇Y-◇m-◇d ◇H:◇i:◇s'" if timed else "'◇Y-◇m-◇d'"
    chunks: list[str] = []
    if str(start or "").strip():
        day = _day(start)
        stamp = f"{day} 00:00:00" if timed else day
        chunks.append(f" {field}>=date_format('{stamp}',{fmt})  and ")
    if str(end or "").strip():
        day = _day(end)
        stamp = f"{day} 23:59:59" if timed else day
        chunks.append(f" {field}<=date_format('{stamp}',{fmt})  and ")
    return chunks


def _plan_min(field: str, start: Any, end: Any) -> list[str]:
    fmt = "'◇Y-◇m-◇d ◇H:◇i:◇s'"
    chunks: list[str] = []
    if str(start or "").strip():
        day = _day(start)
        chunks.append(f"  min({field}) >= date_format('{day} 00:00:00', {fmt}) and  ")
    if str(end or "").strip():
        day = _day(end)
        chunks.append(f" min({field}) <= date_format('{day} 23:59:59', {fmt}) and ")
    return chunks


def _env(ctx: ExecContext) -> ImmutableSandboxedEnvironment:
    env = ImmutableSandboxedEnvironment(undefined=StrictUndefined, autoescape=False)
    env.filters.clear()
    env.filters.update(
        {
            "default": lambda v, d="": d if isinstance(v, Undefined) or v is None or v == "" else v,
            "max": lambda v, m: min(int(v), int(m)),  # “不超过 m”
            "min": lambda v, m: max(int(v), int(m)),
            "upper": lambda v: str(v).upper(),
            "external_code": lambda org_id, system: ctx.external_codes.get(system, {}).get(str(org_id), ""),
            "day": _day,
            "plain": _plain,
            "b64": _b64,
            "quoted_ids": _quoted_ids,
            "plan_where": _plan_where,
            "plan_where1": _plan_where1,
            "plan_check": _plan_check,
        }
    )
    env.globals.clear()
    return env


def _render(env: ImmutableSandboxedEnvironment, template: str, variables: dict[str, Any]) -> str:
    try:
        return env.from_string(template).render(**variables)
    except TemplateError as e:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "参数映射失败（缺少必需参数）") from e


class _HtmlTable(HTMLParser):
    """把服务端渲染的表格收成行。不执行脚本。"""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.rows: list[list[str]] = []
        self._row: list[str] | None = None
        self._cell: list[str] | None = None
        self._skip = 0

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        name = tag.lower()
        if name in ("script", "style"):
            self._skip += 1
        elif name == "tr":
            self._row = []
        elif name in ("td", "th") and self._row is not None:
            self._cell = []

    def handle_endtag(self, tag: str) -> None:
        name = tag.lower()
        if name in ("script", "style") and self._skip:
            self._skip -= 1
        elif name in ("td", "th") and self._cell is not None and self._row is not None:
            self._row.append(_SPACE.sub(" ", "".join(self._cell)).strip())
            self._cell = None
        elif name == "tr" and self._row is not None:
            self.rows.append(self._row)
            self._row = None

    def handle_data(self, data: str) -> None:
        if self._cell is not None and self._skip == 0:
            self._cell.append(data)


def _html_table_rows(raw: bytes, columns: dict[str, str]) -> list[dict[str, str]]:
    parser = _HtmlTable()
    parser.feed(raw.lstrip(b"\xef\xbb\xbf").decode("utf-8", errors="replace"))
    header_at = next((i for i, row in enumerate(parser.rows) if all(label in row for label in columns.values())), None)
    if header_at is None:
        raise PlatformError(ErrorCode.DOWNSTREAM_UNAVAILABLE, "下游页面没有预期的表格列")
    header = parser.rows[header_at]
    index = {label: header.index(label) for label in columns.values()}
    items: list[dict[str, str]] = []
    for row in parser.rows[header_at + 1 :]:
        item: dict[str, str] = {}
        for field, label in columns.items():
            pos = index[label]
            item[field] = row[pos] if pos < len(row) else ""
        if any(item.values()):
            items.append(item)
    return items


def evaluate(expr: str, doc: Any) -> bool:
    """mini 表达式：`<jsonpath> == <JSON 字面量>` 或 `!=`。"""
    m = _EXPR.match(expr)
    if not m:
        raise PlatformError(ErrorCode.INTERNAL, "Connector 映射中的表达式不合法")
    path, op, literal = m.groups()
    value = first(path, doc)
    expected = json.loads(literal)
    return bool(value == expected) if op == "==" else bool(value != expected)


class DeclarativeConnector:
    def __init__(self, name: str, config: dict[str, Any], credentials: CredentialManager | None = None) -> None:
        self.name = name
        self.ops: dict[str, dict[str, Any]] = {o["operation"]: o for o in config.get("operations", [])}
        self.credentials = credentials

    def capabilities(self) -> list[str]:
        return sorted(self.ops)

    def is_write(self, op: str) -> bool:
        return bool(self.ops[op].get("mode", "read") == "write")

    async def execute(self, op: str, params: dict[str, Any], ctx: ExecContext) -> ConnectorResult:
        mapping = self.ops.get(op)
        if mapping is None:
            raise PlatformError(ErrorCode.INTERNAL, f"Connector {self.name} 没有操作 {op}")
        if self.is_write(op):
            ctx.guard_write()
        assert ctx.http is not None
        env = _env(ctx)
        variables = {"args": params}
        req = mapping["request"]
        path = _render(env, req["path"], variables)
        query = {k: _render(env, v, variables) for k, v in (req.get("query") or {}).items()}
        if not req.get("keep_blank_query"):
            query = {k: v for k, v in query.items() if v != ""}
        headers = {k: _render(env, v, variables) for k, v in (req.get("headers") or {}).items()}
        body = None
        if "body" in req:
            body = json.loads(_render(env, json.dumps(req["body"], ensure_ascii=False), variables))
            # 有的下游把空字符串当成“等于空”，未填写的筛选项必须不出现在请求里。
            if req.get("omit_empty") and isinstance(body, dict):
                body = {k: v for k, v in body.items() if v != ""}
        if ctx.idempotency_key:
            headers["Idempotency-Key"] = ctx.idempotency_key
        encoding = str(req.get("body_encoding") or "json").lower()
        if body is not None and encoding == "form" and not isinstance(body, dict):
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, "form 请求体必须是对象")
        if encoding not in ("json", "form"):
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, f"不支持的 body_encoding: {encoding}")
        if str(mapping["response"].get("format") or "json") == "html_table":
            return await self._html_table(mapping, path, query, headers, ctx)
        for attempt in (1, 2):  # 401 刷新凭据后最多重试一次
            auth = await self.credentials.headers(ctx.http) if self.credentials else {}
            try:
                async with ctx.http() as client:
                    r = await client.request(
                        req["method"],
                        path,
                        params=query,
                        headers={**headers, **auth},
                        json=body if encoding == "json" else None,
                        data=body if encoding == "form" else None,
                        timeout=max(ctx.require_time(), 0.05),
                    )
            except Exception as e:
                raise map_error(e) from e
            if r.status_code == 401 and self.credentials and attempt == 1:
                self.credentials.invalidate(next(iter(auth.values()), None))
                continue
            break
        err = http_status_error(r.status_code)
        if err is not None:
            raise err
        return self._classify(mapping, r)

    async def _html_table(
        self,
        mapping: dict[str, Any],
        path: str,
        query: dict[str, str],
        headers: dict[str, str],
        ctx: ExecContext,
    ) -> ConnectorResult:
        """逐页读取服务端渲染的表格，拼成 total + items。只接受 GET。"""
        req = mapping["request"]
        if str(req["method"]).upper() != "GET":
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, "html_table 只支持 GET")
        raw_columns = mapping["response"].get("columns")
        if not isinstance(raw_columns, dict) or not raw_columns:
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, "html_table 需要 columns 表头映射")
        columns = {str(field): str(label) for field, label in raw_columns.items()}
        if any(not label for label in columns.values()):
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, "html_table 需要 columns 表头映射")
        page_param = str(mapping["response"].get("page_param") or "")
        max_pages = int(mapping["response"].get("max_pages") or 1)
        if max_pages < 1 or max_pages > _MAX_HTML_PAGES:
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, f"html_table 页数上限是 {_MAX_HTML_PAGES}")
        unique_by = mapping["response"].get("unique_by")
        unique = str(unique_by) if unique_by else ""
        if unique and unique not in columns:
            raise PlatformError(ErrorCode.INVALID_ARGUMENT, "unique_by 必须是 columns 里的字段")
        items: list[dict[str, str]] = []
        seen: set[str] = set()
        status = 200
        assert ctx.http is not None
        async with ctx.http() as client:
            for page in range(1, max_pages + 1):
                params = dict(query)
                if page_param:
                    params[page_param] = str(page)
                auth = await self.credentials.headers(ctx.http) if self.credentials else {}
                try:
                    response = await client.request(
                        "GET",
                        path,
                        params=params,
                        headers={**headers, **auth},
                        timeout=max(ctx.require_time(), 0.05),
                    )
                except Exception as e:
                    raise map_error(e) from e
                err = http_status_error(response.status_code)
                if err is not None:
                    raise err
                status = response.status_code
                batch = _html_table_rows(response.content, columns)
                if unique:
                    label = columns[unique]
                    batch = [row for row in batch if row.get(unique) not in ("", label)]
                if not batch:
                    break
                added = 0
                for row in batch:
                    if unique:
                        key = row[unique]
                        if key in seen:
                            continue
                        seen.add(key)
                    items.append(row)
                    added += 1
                if added == 0 or not page_param:
                    break
                if page == max_pages:
                    raise PlatformError(ErrorCode.DOWNSTREAM_UNAVAILABLE, "下游表格页数超过上限")
        return ConnectorResult(data={"total": len(items), "items": items}, status_code=status)

    def _classify(self, mapping: dict[str, Any], r: httpx.Response) -> ConnectorResult:
        # 老 PHP 常带 UTF-8 BOM；统一剥 BOM 再解析
        raw = r.content.lstrip(b"\xef\xbb\xbf")
        try:
            doc = json.loads(raw.decode(r.encoding or "utf-8"))
        except (ValueError, UnicodeDecodeError) as e:
            ctype = (r.headers.get("content-type") or "").split(";")[0].strip().lower()
            hint = ""
            head = raw[:64].upper()
            if "html" in ctype or raw[:1] == b"<" or b"<!DOCTYPE" in head:
                hint = "（收到 HTML，请检查系统连接地址是否只填到端口、勿带登录页路径）"
            raise PlatformError(ErrorCode.DOWNSTREAM_UNAVAILABLE, f"下游返回的不是 JSON{hint}") from e
        for rule in mapping.get("errors", []):
            if evaluate(rule["when"], doc):
                raise PlatformError(ErrorCode(rule["map"]), "下游业务规则拒绝")
        resp = mapping["response"]
        if "success_when" in resp and not evaluate(resp["success_when"], doc):
            raise PlatformError(ErrorCode.BUSINESS_RULE_VIOLATION, "下游返回业务失败")
        values = find(resp["data"], doc)
        fields = resp.get("fields")
        if fields:
            values = [{k: first(p, v) for k, p in fields.items()} for v in values]
        if resp.get("wrap") == "items":
            data: Any = {"items": values}
        else:
            data = values if "[*]" in resp["data"] else (values[0] if values else None)
        cursor = None
        if resp.get("next_cursor"):
            nxt = first(resp["next_cursor"], doc)
            cursor = str(nxt) if nxt is not None else None
        return ConnectorResult(data=data, next_cursor=cursor, status_code=r.status_code)

    async def health(self, ctx: ExecContext) -> bool:
        assert ctx.http is not None
        try:
            async with ctx.http() as client:
                return (await client.get("/")).status_code < 500
        except Exception:
            return False

    async def reconcile(self, op: str, idempotency_key: str, ctx: ExecContext) -> ReconcileResult:
        """写操作对账：mapping.reconcile 指向一个只读操作，用幂等键查询是否已执行。"""
        spec = self.ops[op].get("reconcile")
        if not spec:
            return ReconcileResult("unknown")
        try:
            res = await self.execute(spec["operation"], {"idempotency_key": idempotency_key}, ctx)
        except PlatformError:
            return ReconcileResult("unknown")
        found = bool(res.data.get(spec.get("found_field", "found"))) if isinstance(res.data, dict) else bool(res.data)
        return ReconcileResult("succeeded" if found else "not_executed", res.data)


def kb_connector(name: str, config: dict[str, Any], credentials: CredentialManager | None) -> DeclarativeConnector:
    """知识库 Connector（architecture.md 9.4）：只读，search 与 get_document 两个预置操作，路径可配置。"""
    paths = {
        "search": "/api/search",
        "get_document": "/api/documents/{{ args.document_id }}",
        **config.get("paths", {}),
    }
    ops = [
        {
            "operation": "search",
            "mode": "read",
            "request": {
                "method": "GET",
                "path": paths["search"],
                "query": {"q": "{{ args.query }}", "limit": "{{ args.limit | default(5) | max(20) }}"},
            },
            "response": {
                "data": "$.items[*]",
                "fields": {"document_id": "$.id", "title": "$.title", "url": "$.url", "snippet": "$.snippet"},
            },
        },
        {
            "operation": "get_document",
            "mode": "read",
            "request": {"method": "GET", "path": paths["get_document"]},
            "response": {
                "data": "$",
                "fields": {"document_id": "$.id", "title": "$.title", "url": "$.url", "content": "$.content"},
            },
        },
    ]
    return DeclarativeConnector(name, {"operations": ops}, credentials)
