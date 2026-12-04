"""解析浏览器 HAR → 与 openapi/postman 同形的中间 operations（不代登、不存密码）。"""

from __future__ import annotations

import json
import re
from typing import Any
from urllib.parse import parse_qsl, urlparse

from aip.control_plane.importer.openapi import op_name
from aip.libs.common.errors import ErrorCode, PlatformError

_METHODS = frozenset({"GET", "POST", "PUT", "PATCH", "DELETE", "HEAD"})
_SKIP_EXT = frozenset(
    {
        ".js",
        ".css",
        ".map",
        ".png",
        ".jpg",
        ".jpeg",
        ".gif",
        ".svg",
        ".ico",
        ".woff",
        ".woff2",
        ".ttf",
        ".eot",
        ".mp4",
        ".webm",
        ".mp3",
        ".pdf",
    }
)
_STATIC_HOST_HINT = re.compile(r"(cdn\.|static\.|fonts\.|analytics|google-analytics|hotjar)", re.I)
_PATH_PARAM_NUM = re.compile(r"/(\d+)(?=/|$)")
_PATH_PARAM_UUID = re.compile(
    r"/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}(?=/|$)"
)


def load_har(raw: str) -> dict[str, Any]:
    text = raw.strip()
    if not text:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "HAR 文档为空")
    try:
        doc = json.loads(text)
    except json.JSONDecodeError as e:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, f"无法解析 HAR：{e}") from e
    if not isinstance(doc, dict) or not isinstance(doc.get("log"), dict):
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "须为 HAR（根对象含 log）")
    entries = doc["log"].get("entries")
    if not isinstance(entries, list) or not entries:
        raise PlatformError(ErrorCode.INVALID_ARGUMENT, "HAR log.entries 不能为空")
    return doc


def _schema_from_example(value: Any) -> dict[str, Any]:
    if isinstance(value, bool):
        return {"type": "boolean"}
    if isinstance(value, int) and not isinstance(value, bool):
        return {"type": "integer"}
    if isinstance(value, float):
        return {"type": "number"}
    if isinstance(value, str):
        return {"type": "string"}
    if isinstance(value, list):
        if not value:
            return {"type": "array", "items": {"type": "object"}}
        return {"type": "array", "items": _schema_from_example(value[0])}
    if isinstance(value, dict):
        props = {k: _schema_from_example(v) for k, v in list(value.items())[:40]}
        return {"type": "object", "properties": props, "required": list(props)}
    return {"type": "string"}


def _normalize_path(path: str) -> str:
    p = _PATH_PARAM_UUID.sub("/{id}", path)
    p = _PATH_PARAM_NUM.sub("/{id}", p)
    if not p.startswith("/"):
        p = "/" + p
    return p.rstrip("/") or "/"


def _parse_body_text(text: str | None, mime: str) -> Any | None:
    if not text:
        return None
    if "json" not in (mime or "").lower() and not text.lstrip().startswith(("{", "[")):
        return None
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        return None


def _should_keep(entry: dict[str, Any], req: dict[str, Any], resp: dict[str, Any]) -> str | None:
    """返回跳过原因；None 表示保留。"""
    method = str(req.get("method") or "").upper()
    if method not in _METHODS:
        return "非 HTTP 业务方法"
    url = str(req.get("url") or "")
    if not url.startswith(("http://", "https://")):
        return "非 http(s) URL"
    parsed = urlparse(url)
    if _STATIC_HOST_HINT.search(parsed.netloc or ""):
        return "疑似静态/分析域名"
    path = parsed.path or "/"
    lower = path.lower()
    for ext in _SKIP_EXT:
        if lower.endswith(ext):
            return f"静态资源 {ext}"
    status = int(resp.get("status") or 0)
    if status < 200 or status >= 400:
        return f"HTTP {status}"
    mime = str((resp.get("content") or {}).get("mimeType") or "")
    rtype = str(entry.get("_resourceType") or entry.get("_fromCache") or "")
    # Chrome：优先 xhr/fetch；无标记时看 JSON mime
    if rtype and rtype not in ("xhr", "fetch", "document") and "json" not in mime.lower():
        return f"资源类型 {rtype}"
    if "html" in mime.lower() and "json" not in mime.lower():
        return "HTML 响应"
    text = (resp.get("content") or {}).get("text")
    if text is None and "json" not in mime.lower():
        return "无响应体且非 JSON"
    return None


def parse_operations(doc: dict[str, Any]) -> tuple[list[dict[str, Any]], list[str]]:
    """从 HAR entries 去重得到 operations。"""
    entries = doc["log"]["entries"]
    warnings: list[str] = []
    seen: dict[tuple[str, str], dict[str, Any]] = {}
    skipped = 0

    for entry in entries:
        if not isinstance(entry, dict):
            continue
        req = entry.get("request") if isinstance(entry.get("request"), dict) else {}
        resp = entry.get("response") if isinstance(entry.get("response"), dict) else {}
        reason = _should_keep(entry, req, resp)
        if reason:
            skipped += 1
            continue
        method = str(req.get("method") or "").upper()
        parsed = urlparse(str(req.get("url") or ""))
        path = _normalize_path(parsed.path or "/")
        key = (method, path)
        mime = str((resp.get("content") or {}).get("mimeType") or "application/json")
        body_text = (resp.get("content") or {}).get("text")
        sample = _parse_body_text(body_text if isinstance(body_text, str) else None, mime)
        params: list[dict[str, Any]] = []
        for q in req.get("queryString") or []:
            if isinstance(q, dict) and q.get("name"):
                params.append({"name": str(q["name"]), "in": "query", "schema": {"type": "string"}})
        # URL 查询串兜底
        if not params and parsed.query:
            for name, _ in parse_qsl(parsed.query, keep_blank_values=True):
                params.append({"name": name, "in": "query", "schema": {"type": "string"}})
        for seg in re.findall(r"\{([a-zA-Z0-9_]+)\}", path):
            params.append({"name": seg, "in": "path", "required": True, "schema": {"type": "string"}})
        body_schema = None
        post = req.get("postData") if isinstance(req.get("postData"), dict) else None
        if post:
            raw_body = post.get("text")
            req_mime = str(post.get("mimeType") or "")
            parsed_body = _parse_body_text(raw_body if isinstance(raw_body, str) else None, req_mime)
            if parsed_body is not None:
                body_schema = _schema_from_example(parsed_body)
        response_schema = _schema_from_example(sample) if sample is not None else {"type": "object"}
        name = op_name(None, method.lower(), path)
        if not re.match(r"^[a-z][a-z0-9_]*$", name):
            name = f"op_{abs(hash(name)) % 10_000:04d}"
        # 同 path 多 method 时保留名称唯一
        base_name = name
        n = 2
        used = {v["operation"] for v in seen.values()}
        while name in used and (method, path) not in seen:
            name = f"{base_name}_{n}"
            n += 1
        desc = f"HAR 捕获 {method} {path}"
        op = {
            "operation": name,
            "operation_id": name,
            "method": method,
            "path": path,
            "summary": desc,
            "description": desc,
            "parameters": params,
            "body_schema": body_schema,
            "response_schema": response_schema,
        }
        # 后出现的带样例响应优先覆盖
        prev = seen.get(key)
        if prev is None or (sample is not None and prev.get("_has_sample") is not True):
            op["_has_sample"] = sample is not None
            seen[key] = op

    if skipped:
        warnings.append(f"已跳过 {skipped} 条非 API / 静态 / 失败请求")
    ops = [{k: v for k, v in op.items() if k != "_has_sample"} for op in seen.values()]
    if not ops:
        raise PlatformError(
            ErrorCode.INVALID_ARGUMENT,
            "未从 HAR 解析出可用 API（请用浏览器导出含 XHR/fetch 的 HAR，且响应为 JSON）",
        )
    warnings.append(f"从 HAR 去重得到 {len(ops)} 个候选 operation；请点测后勾选落库")
    return ops, warnings
