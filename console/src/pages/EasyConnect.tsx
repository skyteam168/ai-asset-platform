/** 简易接入向导：登记连接 → 鉴权（无/Cookie）→ 手工接口点测 → 勾选生成 Tool 草稿。 */
import {
  Alert, Button, DatePicker, Form, Input, Radio, Select, Space, Steps, Table, Tag, Typography,
} from "antd";
import dayjs from "dayjs";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { get, post, put, type Page } from "../api";
import { useAuth } from "../auth";
import { JsonView, PageCard, useOrgs } from "../components";
import { useAction, useLoad } from "../hooks";
import { t } from "../i18n";
import type { Asset, Ceiling, Connection, Consumer, Grant } from "../types";
import { publishedToolRef } from "./confirmSheet";
import { inferSuccessWhen, sampleHasPii } from "./responseHints";
import { alreadyGranted, coveringCeiling, rememberedConsumer, rememberConsumer } from "./shelfReuse";

interface OpRow {
  key: string;
  operation: string;
  method: string;
  path: string;
  success_when?: string;
  data: string;
  title?: string;
  description?: string;
  params: Record<string, string>;
  mode: "read" | "write";
  approverRole?: string;
  compensationRef?: string | null;
  /** null 表示点测后发现疑似个人信息，必须由人选择。 */
  pii: boolean | null;
  classification: number;
  selected: boolean;
  /** 点测是否通过；未点测为 undefined，改了参数会清空。 */
  passed?: boolean;
  sample?: unknown;
  tryError?: string;
}

/** AI 生成的 OpenAPI 预览里，工具与连接器操作的最小形状。 */
interface ToolPreview {
  name?: string;
  description?: string;
  connector_ref?: { operation?: string };
}

interface ConfigOp {
  operation: string;
  request: { method: string; path: string; query?: Record<string, string> };
  response?: { data?: string; success_when?: string };
}

interface DraftOut {
  connector_config: Record<string, unknown>;
  tools: { capability_id: string; description?: string }[];
  warnings: string[];
  connector_instance_id?: string | null;
  drafts?: { asset_id: string; version_id: string; capability_id: string; state?: string }[];
}

type AuthMode = "none" | "cookie" | "bearer" | "api_key" | "login" | "shoe_mes";

const DOMAINS = [
  { value: "production", label: t("生产") },
  { value: "facility", label: t("设备与厂务") },
  { value: "finance", label: t("财务") },
  { value: "common", label: t("通用") },
];

/** 鞋业 MES：先用公钥加密口令再换票。公钥不是口令，口令仍由运维当场输入并进保险箱。 */
const SHOE_MES_AUTH: Record<string, unknown> = {
  mode: "login",
  path: "/api/yeagle-auth/auth/login",
  token_path: "$.data",
  ttl_from: "jwt_exp",
  header: "Authorization",
  prefix: "",
  transform: [{
    op: "rsa_encrypt",
    public_key: "MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAl8VcjD5fSC6pdGkUgl8CIT8JXFx0ESLFRO42gfHyzig+jwJVlp1wB3Xx4wNtRDaVbrr4kIh2knwhajgbdU03nIX7UgqepaZSPXH3TyssYjh0EGqIFPrLLR3lMGqgcwz2ctTgMH+sVo3eeV7pYBBqaLZwIUXacmYqog39uF1bPT8DBp5nDSgVLYUrEK1e2mAsmZqQeU0tlNajhzW6xD5M2lbgHmUUAJsH4uT63XRkLxZIRKrKyIIczdSiLP3N3nKHy7XavE2XByDpj/lDF1hsVAqy5HJZOjrsNye5Mauet7ZZmtgUl0/jFMFFEphDv8qPKX0CcyAj1NGe9i9pgelO2wIDAQAB",
    padding: "PKCS1v15",
    as: "encrypted_password",
    input: "{{secret.password}}",
  }],
  body: {
    grantType: "password",
    userType: "local",
    username: "{{secret.username}}",
    password: "{{vars.encrypted_password}}",
  },
};

/** 每行「名称=值」，空行忽略。 */
function parseParams(text: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (text ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const i = trimmed.indexOf("=");
    if (i <= 0) continue;
    out[trimmed.slice(0, i).trim()] = trimmed.slice(i + 1).trim();
  }
  return out;
}

function queryTemplate(params: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.keys(params).map((k) => [k, `{{ args.${k} }}`]));
}

/** 中文系统名等 → 合法小写标识；无法派生时回落 fallback。 */
function toIdent(raw: string, fallback: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9_]+/g, "_").replace(/^_+|_+$/g, "").replace(/_+/g, "_");
  if (/^[a-z][a-z0-9_]*$/.test(cleaned)) return cleaned.slice(0, 64);
  return fallback;
}

export function EasyConnectPage() {
  const { companies } = useOrgs();
  const { has } = useAuth();
  const act = useAction();
  const existing = useLoad(() => get<Page<Connection>>("/connections"), []);
  const consumers = useLoad(() => get<Page<Consumer>>("/consumers"), []);
  const [step, setStep] = useState(0);
  const [domain, setDomain] = useState("production");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [shelfMsg, setShelfMsg] = useState<string | null>(null);
  const [checksReady, setChecksReady] = useState(false);
  const [consumerId, setConsumerId] = useState<string | undefined>();
  const [connForm] = Form.useForm();
  const envWatch = Form.useWatch("env", connForm) as string | undefined;
  const [authForm] = Form.useForm();
  const [connectionId, setConnectionId] = useState<string | null>(null);
  const [useExisting, setUseExisting] = useState(false);
  const [authMode, setAuthMode] = useState<AuthMode>("login");
  const [authCfg, setAuthCfg] = useState<Record<string, unknown>>({ mode: "none" });
  const [authOk, setAuthOk] = useState<string | null>(null);
  const [ops, setOps] = useState<OpRow[]>([]);
  const [opForm] = Form.useForm();
  const [aiText, setAiText] = useState("");
  const [aiModel, setAiModel] = useState("");
  const [aiBusy, setAiBusy] = useState(false);
  const [aiNote, setAiNote] = useState<string | null>(null);
  const [tryQueue, setTryQueue] = useState<string[]>([]);
  const trying = useRef(false);
  const [piiAck, setPiiAck] = useState(false);
  const [classLevel, setClassLevel] = useState(2);
  const published = useLoad(() => get<Page<Asset>>("/assets"), []);
  const changesData = Form.useWatch("changes_data", opForm) as string | undefined;
  const [result, setResult] = useState<DraftOut | null>(null);
  const scheme = Form.useWatch("scheme", connForm) as string | undefined;

  useEffect(() => {
    if (!connectionId || consumerId) return;
    const remembered = rememberedConsumer(connectionId);
    const known = (consumers.data?.items ?? []).some((c) => c.id === remembered);
    if (remembered && known) setConsumerId(remembered);
  }, [connectionId, consumerId, consumers.data]);
  const exception = scheme === "http";

  const connectorConfig = useMemo(
    () => ({
      auth: authCfg,
      operations: ops.map((o) => {
        const query = queryTemplate(o.params);
        return {
          operation: o.operation,
          mode: o.mode || "read",
          request: {
            method: o.method,
            path: o.path,
            headers: { Accept: "application/json" },
            ...(Object.keys(query).length ? { query } : {}),
          },
          response: {
            data: o.data || "$.data",
            ...(o.success_when ? { success_when: o.success_when } : {}),
          },
        };
      }),
    }),
    [ops, authCfg],
  );

  const createConnection = async () => {
    if (useExisting) {
      const v = await connForm.validateFields(["existing_id"]);
      if (!v.existing_id) return;
      const row = (existing.data?.items ?? []).find((c) => c.id === v.existing_id);
      if (row) {
        connForm.setFieldsValue({
          company_id: row.company_id,
          system_key: row.system_key,
          env: row.env,
          base_url: row.base_url,
          scheme: row.scheme,
        });
      }
      setConnectionId(v.existing_id as string);
      setStep(1);
      return;
    }
    const v = await connForm.validateFields();
    const body = {
      ...v,
      tls_mode: v.scheme === "http" ? undefined : v.tls_mode,
      transport_exception_expires_at: v.transport_exception_expires_at?.toISOString?.() ?? v.transport_exception_expires_at,
      pins: [],
    };
    const created = await act(() => post<Connection>("/connections", body), t("已登记系统连接"));
    if (!created?.id) return;
    setConnectionId(created.id);
    existing.reload();
    setStep(1);
  };

  const saveAuth = async () => {
    if (!connectionId) return;
    if (authMode === "none") {
      setAuthCfg({ mode: "none" });
      setAuthOk(t("已选择无需登录"));
      setStep(2);
      return;
    }
    const v = await authForm.validateFields();
    let credBody: Record<string, string>;
    let auth: Record<string, unknown>;
    if (authMode === "bearer") {
      credBody = { token: v.token };
      auth = { mode: "bearer" };
    } else if (authMode === "api_key") {
      credBody = { api_key: v.api_key };
      auth = { mode: "api_key", header: v.header || "X-API-Key" };
    } else if (authMode === "login") {
      credBody = { username: v.username, password: v.password };
      auth = {
        mode: "login",
        path: v.login_path,
        token_path: v.token_path || "$.data.token",
        ttl_s: 1800,
      };
    } else if (authMode === "shoe_mes") {
      credBody = { username: v.username, password: v.password };
      auth = SHOE_MES_AUTH;
    } else {
      credBody = { username: v.username, password: v.password };
      auth = {
        mode: "cookie",
        path: v.login_path,
        body_encoding: "form",
        username_field: v.username_field,
        password_field: v.password_field,
        cookie_name: v.cookie_name,
        success_when: v.success_when,
        ttl_s: 7200,
      };
    }
    const cred = await act(
      () => put<{ id: string; credential_ref: string }>(`/connections/${connectionId}/credentials`, credBody),
      t("凭据已写入密管"),
    );
    if (!cred) return;
    const probe = await act(() => post<{ ok: boolean; detail?: string; cookie_name?: string; expires_in_s?: number }>(
      `/connections/${connectionId}/test-auth`,
      { auth },
    ));
    if (!probe?.ok) {
      setAuthOk(null);
      return;
    }
    setAuthCfg(auth);
    setAuthOk(authMode === "cookie"
      ? t("登录测试通过（Cookie {0}，约 {1} 秒）", [probe.cookie_name ?? "PHPSESSID", String(probe.expires_in_s ?? "?")])
      : t("登录测试通过，可以添加接口了。"));
    setStep(2);
  };

  const addOp = async () => {
    const v = await opForm.validateFields();
    setOps((prev) => [
      ...prev,
      {
        key: `${Date.now()}`,
        operation: v.operation,
        method: v.method,
        path: v.path,
        success_when: v.success_when || undefined,
        data: v.data || "$.data",
        title: v.title,
        description: v.description,
        params: parseParams(v.params_text),
        mode: v.changes_data === "write" ? "write" : "read",
        approverRole: v.changes_data === "write" ? v.approver_role : undefined,
        compensationRef: v.changes_data === "write" ? (v.compensation_ref || null) : null,
        pii: null,
        classification: 2,
        selected: false,
      },
    ]);
    opForm.resetFields(["operation", "path", "title", "description", "success_when", "data", "params_text"]);
  };

  const tryOp = async (row: OpRow) => {
    if (!connectionId) return;
    const env = String(connForm.getFieldValue("env") || "test");
    if (row.mode === "write" && env !== "test" && env !== "sandbox") {
      setOps((prev) => prev.map((o) => (
        o.key === row.key ? { ...o, passed: false, selected: false, tryError: t("写操作只能在测试环境点测") } : o
      )));
      return;
    }
    const out = await act(() => post<{ ok: boolean; sample?: unknown; item_count?: number }>(
      "/importer/try-operation",
      {
        connection_id: connectionId,
        connector_config: connectorConfig,
        operation: row.operation,
        params: row.params,
        allow_write: row.mode === "write",
      },
    ));
    setOps((prev) => prev.map((o) => {
      if (o.key !== row.key) return o;
      const ok = Boolean(out?.ok);
      const hinted = ok ? inferSuccessWhen(out?.sample) : null;
      return {
        ...o,
        sample: out ?? undefined,
        passed: ok,
        selected: ok,
        success_when: o.success_when || hinted || undefined,
        pii: o.pii != null ? o.pii : (ok ? (sampleHasPii(out?.sample) ? null : false) : o.pii),
        tryError: out ? undefined : t("点测失败"),
      };
    }));
  };

  useEffect(() => {
    if (trying.current || tryQueue.length === 0) return;
    const key = tryQueue[0];
    const row = ops.find((o) => o.key === key);
    if (!row || row.passed || Object.values(row.params).some((v) => !String(v).trim())) {
      setTryQueue((q) => q.slice(1));
      return;
    }
    trying.current = true;
    void tryOp(row).finally(() => {
      trying.current = false;
      setTryQueue((q) => q.slice(1));
    });
  }, [tryQueue, ops]);

  /** 改了参数，之前的点测结果作废，必须重新点测通过才能勾选。 */
  const setParam = (key: string, name: string, value: string) => {
    setOps((prev) => prev.map((o) => (
      o.key === key
        ? { ...o, params: { ...o.params, [name]: value }, passed: undefined, sample: undefined, tryError: undefined, selected: false }
        : o
    )));
  };

  /** AI 只生成只读候选：GET 且不含路径参数；写操作与路径参数接口直接跳过。候选仍需点测通过才能勾选。 */
  const suggestOps = async () => {
    if (!connectionId) return;
    if (aiText.trim().length < 20) {
      setAiNote(t("说明至少写 20 个字，例如：查询某车间当天的产量日报，只读。"));
      return;
    }
    if (!/^[\w.-]+@\d+\.\d+\.\d+$/.test(aiModel.trim())) {
      setAiNote(t("模型档案格式为 名称@x.y.z，例如 gpt-4o-mini@1.0.0"));
      return;
    }
    const sys = toIdent(String(connForm.getFieldValue("system_key") || "system"), "system");
    setAiBusy(true);
    const gen = await act(() => post<{ document: string; warnings: string[] }>("/importer/generate-openapi", {
      description: aiText.trim(),
      model_profile: aiModel.trim(),
      extras: [],
      domain_hint: domain,
      system_hint: sys,
      connection_id: connectionId,
    }));
    if (!gen) {
      setAiBusy(false);
      setAiNote(t("生成失败，请检查模型档案或说明文字。"));
      return;
    }
    const preview = await act(() => post<{ tools: ToolPreview[]; connector_config: { operations?: ConfigOp[] } }>(
      "/importer/openapi",
      {
        document: gen.document,
        connector_name: toIdent(`${sys}_ai`, "system_ai"),
        domain,
        system: sys,
        persist: false,
        connection_id: null,
        owner_org_id: null,
        enrich_descriptions: false,
        model_profile: null,
        include_operations: null,
      },
    ));
    setAiBusy(false);
    if (!preview) {
      setAiNote(t("候选接口解析失败，请换个说明再试。"));
      return;
    }
    const cfgOps = preview.connector_config.operations ?? [];
    const existing = new Set(ops.map((o) => o.operation));
    const rows: OpRow[] = [];
    let skipped = 0;
    for (const tool of preview.tools ?? []) {
      const opName = tool.connector_ref?.operation ?? "";
      const cfg = cfgOps.find((c) => c.operation === opName);
      if (!cfg || existing.has(opName)) continue;
      if (cfg.request.method !== "GET" || cfg.request.path.includes("{{")) {
        skipped += 1;
        continue;
      }
      rows.push({
        key: `ai-${opName}`,
        operation: opName,
        method: cfg.request.method,
        path: cfg.request.path,
        success_when: cfg.response?.success_when,
        data: cfg.response?.data || "$.data",
        title: tool.name || opName,
        description: tool.description,
        params: Object.fromEntries(Object.keys(cfg.request.query ?? {}).map((k) => [k, ""])),
        mode: "read",
        pii: null,
        classification: 2,
        selected: false,
      });
    }
    if (!rows.length) {
      setAiNote(t("没有可用的只读候选。AI 给出的接口多为写操作或需要路径参数，已跳过 {0} 个。", [String(skipped)]));
      return;
    }
    setOps((prev) => [...prev, ...rows]);
    setTryQueue(rows.filter((r) => Object.values(r.params).every((v) => String(v).trim())).map((r) => r.key));
    setAiNote(t("已列出 {0} 个只读候选（跳过 {1} 个写操作或需路径参数的接口）。没有参数的会自动点测，有参数的填完后点「点测全部」。", [String(rows.length), String(skipped)]));
  };

  const persist = async () => {
    if (!connectionId) return;
    const selected = ops.filter((o) => o.selected);
    if (!selected.length) return;
    if (selected.some((o) => o.pii == null)) {
      setShelfMsg(t("点测结果里可能有个人信息。请先为每个已选接口选择「含」或「不含」。"));
      return;
    }
    if (selected.some((o) => o.pii) && !piiAck) {
      setShelfMsg(t("含个人信息的接口不走快速通道。请确认密级后再生成草稿。"));
      return;
    }
    if (selected.some((o) => o.mode === "write" && !o.approverRole)) {
      setShelfMsg(t("会改数据的接口要选审批人。"));
      return;
    }
    const sk = String(connForm.getFieldValue("system_key") || "system");
    const system = toIdent(sk, "system");
    const connector_name = toIdent(`${system}_easy`, "system_easy");
    const body = {
      connector_name,
      domain,
      system,
      connection_id: connectionId,
      auth: authCfg,
      persist: true,
      operations: selected.map((o) => ({
        operation: o.operation,
        method: o.method,
        path: o.path,
        mode: o.mode,
        query: queryTemplate(o.params),
        success_when: o.success_when,
        data: o.data,
        title: o.title,
        description: o.description,
        approver_role: o.mode === "write" ? o.approverRole : undefined,
        compensation_ref: o.mode === "write" ? (o.compensationRef || undefined) : undefined,
        data_classification: o.classification,
        pii: Boolean(o.pii),
      })),
    };
    const r = await act(() => post<DraftOut>("/importer/manual", body), t("已生成 Tool 草稿"));
    if (r) {
      setResult(r);
      setChecksReady(false);
      setShelfMsg(null);
      setStep(3);
    }
  };

  const companyCode = () => {
    const id = connForm.getFieldValue("company_id") as string | undefined;
    return companies.find((c) => c.id === id)?.code ?? "HQ";
  };

  const prepareShelf = async () => {
    const drafts = result?.drafts ?? [];
    if (!drafts.length) return;
    const code = companyCode();
    for (const d of drafts) {
      const opName = d.capability_id.split(".").pop() ?? "";
      const row = ops.find((o) => o.operation === opName);
      const args = row?.params ?? {};
      const functional = await act(() => post(`/versions/${d.version_id}/test-cases`, {
        name: "正常查询",
        kind: "functional",
        args,
        principal: { company: code, clearance: 2 },
        expect: { status: "succeeded" },
        critical: true,
      }));
      if (!functional) return;
      const permission = await act(() => post(`/versions/${d.version_id}/test-cases`, {
        name: "无授权被拒",
        kind: "permission",
        args,
        principal: { company: code, granted: false },
        expect: { status: "failed", error_code: "PERMISSION_DENIED" },
        critical: true,
      }));
      if (!permission) return;
      const sheet = await act(() => put(`/versions/${d.version_id}/acceptance`, {
        scenarios: [row?.title || d.capability_id],
        accuracy: 0.95,
        max_latency_ms: 8000,
      }));
      if (!sheet) return;
      const submitted = await act(() => post<{ passed: boolean; problems?: string[] }>(`/versions/${d.version_id}/submit`));
      if (!submitted) return;
      if (!submitted.passed) {
        setChecksReady(false);
        setShelfMsg(t("检查未通过：{0}", [(submitted.problems ?? []).join("；") || d.capability_id]));
        return;
      }
    }
    setChecksReady(true);
    setShelfMsg(t("检查材料已提交。请业务负责人、安全负责人分别打开「审批待办」点通过，不能是同一个人，也不用填写 JSON。"));
  };

  const runLab = async () => {
    const drafts = result?.drafts ?? [];
    for (const d of drafts) {
      const lab = await act(() => post<{ passed: boolean }>(`/versions/${d.version_id}/run-tests`));
      if (!lab) return;
      if (!lab.passed) {
        setShelfMsg(t("自动检查未通过"));
        return;
      }
    }
    setShelfMsg(t("自动检查已通过，等待两位负责人审批。"));
  };

  const giveToWorkbench = async (picked: string) => {
    const drafts = result?.drafts ?? [];
    const consumer = (consumers.data?.items ?? []).find((c) => c.id === picked);
    if (!consumer || !drafts.length || !connectionId) return;
    const assetIds = drafts.map((d) => d.asset_id);
    const listed = await act(() => get<Page<Ceiling>>("/grant-ceilings"));
    const existingGrants = await act(() => get<Page<Grant>>("/grants"));
    if (!listed || !existingGrants) return;
    const env = String(connForm.getFieldValue("env") || "test");
    let ceilingId = coveringCeiling(listed.items, consumer.company_id, assetIds, 2)?.id;
    const reused = Boolean(ceilingId);
    if (!ceilingId) {
      const created = await act(() => post<{ id: string }>("/grant-ceilings", {
        company_id: consumer.company_id,
        asset_set: { asset_ids: assetIds },
        max_classification: 2,
      }));
      if (!created?.id) return;
      ceilingId = created.id;
    }
    const expires = new Date(Date.now() + 180 * 24 * 3600 * 1000).toISOString();
    for (const d of drafts) {
      if (alreadyGranted(existingGrants.items, d.asset_id, consumer.id, env)) continue;
      const grant = await act(() => post("/grants", {
        asset_id: d.asset_id,
        ceiling_id: ceilingId,
        grantee_type: "consumer",
        grantee_id: consumer.id,
        env,
        expires_at: expires,
      }));
      if (!grant) return;
    }
    rememberConsumer(connectionId, consumer.id);
    setShelfMsg(reused
      ? (env === "test"
        ? t("已沿用现有授权上限。测试环境在两位负责人通过后，点「测试环境全量」。")
        : t("已沿用现有授权上限。正式环境仍到资产页发布。"))
      : (env === "test"
        ? t("这些工具还不在授权上限里，已新建一条。测试环境在两位负责人通过后，点「测试环境全量」。")
        : t("这些工具还不在授权上限里，已新建一条。正式环境仍到资产页发布。")));
  };

  /** 测试环境：审批已通过时，灰度后立刻全量（最少调用次数 0）。正式环境不走这里。 */
  const releaseTest = async () => {
    const drafts = result?.drafts ?? [];
    const companyId = String(connForm.getFieldValue("company_id") || "");
    if (!drafts.length || !companyId) return;
    const exposure = ["rest", "mcp"];
    const next = new Map<string, string>();
    for (const d of drafts) {
      const detail = await act(() => get<{ state: string }>(`/versions/${d.version_id}`));
      if (!detail) return;
      let state = detail.state;
      if (state === "approved") {
        const started = await act(() => post<{ release_id?: string }>(`/versions/${d.version_id}/canary`, {
          env: "test",
          scope: { company_ids: [companyId] },
          exposure,
          min_calls: 0,
        }));
        if (!started) return;
        state = "canary";
      }
      if (state === "canary") {
        const promoted = await act(() => post<{ passed: boolean; calls?: number; error_rate?: number }>(
          `/versions/${d.version_id}/promote`,
          { env: "test", scope: { group: true }, exposure, min_calls: 0 },
        ));
        if (!promoted) return;
        if (!promoted.passed) {
          setShelfMsg(t("全量未通过：调用 {0} 次，错误率 {1}", [String(promoted.calls ?? 0), String(promoted.error_rate ?? 0)]));
          return;
        }
        state = "active";
      }
      if (state !== "active") {
        setShelfMsg(t("还没审批完（当前 {0}）。两位负责人通过后再点。", [state]));
        return;
      }
      next.set(d.version_id, state);
    }
    setResult((prev) => prev ? {
      ...prev,
      drafts: (prev.drafts ?? []).map((d) => ({ ...d, state: next.get(d.version_id) ?? d.state })),
    } : prev);
    setShelfMsg(t("测试环境已全量。让工作台刷新工具列表。"));
  };

  return (
    <PageCard>
      <Typography.Title level={4} style={{ marginTop: 0 }}>{t("简易接入")}</Typography.Title>
      <Typography.Paragraph type="secondary">
        {t("登记系统，选择登录方式，添加要查询的接口。草稿生成后可以准备检查，并直接发给工作台。业务验收和安全审核仍要另外两个人点通过。")}
      </Typography.Paragraph>
      <Steps
        current={step}
        style={{ marginBottom: 24 }}
        items={[
          { title: t("系统") },
          { title: t("怎么登录") },
          { title: t("接口") },
          { title: t("上架") },
        ]}
      />

      {step === 0 && (
        <Form form={connForm} layout="vertical" initialValues={{ scheme: "http", env: "test", tls_mode: "system_ca" }}
          onValuesChange={(ch) => {
            if (ch.scheme === "http") connForm.setFieldsValue({ base_url: "http://" });
            if (ch.scheme === "https") connForm.setFieldsValue({ base_url: "https://", tls_mode: "system_ca" });
          }}>
          <Form.Item label={t("所属领域")}>
            <Select style={{ width: 200 }} value={domain} onChange={setDomain} options={DOMAINS} />
          </Form.Item>
          <Radio.Group
            value={useExisting ? "existing" : "new"}
            onChange={(e) => setUseExisting(e.target.value === "existing")}
            style={{ marginBottom: 16 }}
            options={[
              { value: "new", label: t("新建系统连接") },
              { value: "existing", label: t("选用已有连接") },
            ]}
          />
          {useExisting ? (
            <Form.Item name="existing_id" label={t("已有连接")} rules={[{ required: true, message: t("请选择已有连接") }]}>
              <Select
                loading={existing.loading}
                placeholder={t("系统 / 环境 / 地址")}
                options={(existing.data?.items ?? []).map((c) => ({
                  value: c.id,
                  label: `${c.system_key}（${c.env}） · ${c.base_url} · ${c.status}`,
                }))}
              />
            </Form.Item>
          ) : (
            <>
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                message={t("系统标识请用英文小写（如 repair）。同一公司+系统+环境只能登记一次；若已登记请改选「选用已有连接」。")} />
              <Space style={{ display: "flex" }} align="start" wrap>
                <Form.Item name="company_id" label={t("公司")} rules={[{ required: true }]} style={{ width: 200 }}>
                  <Select options={companies.map((c) => ({ value: c.id, label: c.code }))} />
                </Form.Item>
                <Form.Item name="system_key" label={t("系统")}
                  rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{1,63}$/, message: t("小写字母开头，仅含 a-z / 0-9 / _") }]}>
                  <Input placeholder="shoe_mes" />
                </Form.Item>
                <Form.Item name="env" label={t("环境")}>
                  <Select style={{ width: 120 }} options={["sandbox", "test", "staging", "prod"].map((e) => ({ value: e, label: e }))} />
                </Form.Item>
              </Space>
              <Form.Item name="base_url" label={t("地址")}
                extra={t("只填到主机和端口，不要带 /Index/login 等页面路径")}
                rules={[{
                  required: true,
                  validator: async (_, v: string) => {
                    if (!v || !/^https?:\/\//.test(v)) throw new Error(t("以 http:// 或 https:// 开头"));
                    try {
                      const u = new URL(v);
                      if (u.pathname && u.pathname !== "/") throw new Error(t("地址不要带路径（如登录页）"));
                    } catch (e) {
                      if (e instanceof Error && e.message) throw e;
                      throw new Error(t("地址不合法"));
                    }
                  },
                }]}>
                <Input placeholder="http://10.10.130.199:8082" />
              </Form.Item>
              <Form.Item name="scheme" label={t("协议")}>
                <Select style={{ width: 140 }} options={[{ value: "http", label: "http" }, { value: "https", label: "https" }]} />
              </Form.Item>
              {exception && (
                <>
                  <Alert type="warning" showIcon style={{ marginBottom: 12 }}
                    message={t("传输例外：仅限内网地址、需数据 Owner 审批（生产需两人）、最长 90 天，只能使用服务账号身份。")} />
                  <Form.Item name="transport_exception_reason" label={t("例外理由")} rules={[{ required: true }]}>
                    <Input placeholder={t("内网老系统明文 HTTP")} />
                  </Form.Item>
                  <Form.Item name="transport_exception_expires_at" label={t("到期日")} rules={[{ required: true }]}
                    initialValue={dayjs().add(60, "day")}>
                    <DatePicker disabledDate={(d) => d.isBefore(dayjs()) || d.isAfter(dayjs().add(90, "day"))} />
                  </Form.Item>
                </>
              )}
            </>
          )}
          <Button type="primary" onClick={() => void createConnection()}>{t("下一步：鉴权")}</Button>
        </Form>
      )}

      {step === 1 && (
        <Space direction="vertical" style={{ width: "100%" }} size="middle">
          <Typography.Text type="secondary">{t("连接")}：<Typography.Text code>{connectionId}</Typography.Text></Typography.Text>
          <Radio.Group value={authMode} onChange={(e) => {
            const mode = e.target.value as AuthMode;
            setAuthMode(mode);
            setAuthOk(null);
            authForm.resetFields();
            if (mode === "login") authForm.setFieldsValue({ login_path: "/api/login", token_path: "$.data.token" });
            if (mode === "api_key") authForm.setFieldsValue({ header: "X-API-Key" });
            if (mode === "cookie") authForm.setFieldsValue({
              login_path: "/Index/login/login_do.html",
              username_field: "user_name",
              password_field: "password",
              cookie_name: "PHPSESSID",
              success_when: "$.code == 1",
            });
          }}
            optionType="button"
            options={[
              { value: "none", label: t("不用登录") },
              { value: "login", label: t("账号密码换令牌") },
              { value: "shoe_mes", label: t("鞋业 MES") },
              { value: "bearer", label: t("固定令牌") },
              { value: "api_key", label: t("接口密钥") },
              { value: "cookie", label: t("网页登录（Cookie）") },
            ]} />
          {authMode === "bearer" && (
            <Form form={authForm} layout="vertical">
              <Form.Item name="token" label={t("令牌")} rules={[{ required: true }]}
                extra={t("只写入保险箱，不会出现在日志里。")}>
                <Input.Password autoComplete="new-password" style={{ maxWidth: 480 }} />
              </Form.Item>
            </Form>
          )}
          {authMode === "api_key" && (
            <Form form={authForm} layout="vertical" initialValues={{ header: "X-API-Key" }}>
              <Space wrap align="start">
                <Form.Item name="header" label={t("请求头名称")} rules={[{ required: true }]}>
                  <Input style={{ width: 180 }} />
                </Form.Item>
                <Form.Item name="api_key" label={t("密钥")} rules={[{ required: true }]}>
                  <Input.Password autoComplete="new-password" style={{ width: 280 }} />
                </Form.Item>
              </Space>
            </Form>
          )}
          {authMode === "login" && (
            <Form form={authForm} layout="vertical" initialValues={{ login_path: "/api/login", token_path: "$.data.token" }}>
              <Space wrap align="start">
                <Form.Item name="login_path" label={t("登录路径")} rules={[{ required: true }]} style={{ minWidth: 280 }}>
                  <Input />
                </Form.Item>
                <Form.Item name="token_path" label={t("令牌位置")} extra={t("例如 $.data.token。不知道就先试 $.data.token 或 $.data")}>
                  <Input style={{ width: 220 }} />
                </Form.Item>
              </Space>
              <Space wrap align="start">
                <Form.Item name="username" label={t("用户名")} rules={[{ required: true }]}>
                  <Input autoComplete="off" style={{ width: 220 }} />
                </Form.Item>
                <Form.Item name="password" label={t("密码")} rules={[{ required: true }]}>
                  <Input.Password autoComplete="new-password" style={{ width: 220 }} />
                </Form.Item>
              </Space>
              <Alert type="info" showIcon message={t("账号密码只写入 OpenBao，不会出现在日志或接口响应中。")} />
            </Form>
          )}
          {authMode === "shoe_mes" && (
            <Form form={authForm} layout="vertical">
              <Alert type="info" showIcon style={{ marginBottom: 12 }}
                message={t("鞋业 MES 会先取公钥再加密口令。你只填账号和密码。")} />
              <Space wrap align="start">
                <Form.Item name="username" label={t("用户名")} rules={[{ required: true }]}>
                  <Input autoComplete="off" style={{ width: 220 }} />
                </Form.Item>
                <Form.Item name="password" label={t("密码")} rules={[{ required: true }]}>
                  <Input.Password autoComplete="new-password" style={{ width: 220 }} />
                </Form.Item>
              </Space>
            </Form>
          )}
          {authMode === "cookie" && (
            <Form form={authForm} layout="vertical" initialValues={{
              login_path: "/Index/login/login_do.html",
              username_field: "user_name",
              password_field: "password",
              cookie_name: "PHPSESSID",
              success_when: "$.code == 1",
            }}>
              <Space wrap style={{ display: "flex" }} align="start">
                <Form.Item name="login_path" label={t("登录路径")} rules={[{ required: true }]} style={{ minWidth: 280 }}>
                  <Input />
                </Form.Item>
                <Form.Item name="cookie_name" label={t("Cookie 名")} rules={[{ required: true }]}>
                  <Input style={{ width: 140 }} />
                </Form.Item>
                <Form.Item name="success_when" label={t("成功条件")}>
                  <Input style={{ width: 180 }} />
                </Form.Item>
              </Space>
              <Space wrap style={{ display: "flex" }} align="start">
                <Form.Item name="username_field" label={t("用户名字段")} rules={[{ required: true }]}>
                  <Input style={{ width: 140 }} />
                </Form.Item>
                <Form.Item name="password_field" label={t("密码字段")} rules={[{ required: true }]}>
                  <Input style={{ width: 140 }} />
                </Form.Item>
              </Space>
              <Space wrap style={{ display: "flex" }} align="start">
                <Form.Item name="username" label={t("用户名")} rules={[{ required: true }]}>
                  <Input autoComplete="off" style={{ width: 220 }} />
                </Form.Item>
                <Form.Item name="password" label={t("密码")} rules={[{ required: true }]}>
                  <Input.Password autoComplete="new-password" style={{ width: 220 }} />
                </Form.Item>
              </Space>
              <Alert type="info" showIcon message={t("账号密码只写入 OpenBao，不会出现在日志或接口响应中。")} />
            </Form>
          )}
          {authOk && <Alert type="success" showIcon message={authOk} />}
          <Space>
            <Button onClick={() => setStep(0)}>{t("上一步")}</Button>
            <Button type="primary" onClick={() => void saveAuth()}>
              {authMode === "none" ? t("下一步：接口") : t("保存凭据并测试登录")}
            </Button>
          </Space>
        </Space>
      )}

      {step === 2 && (
        <Space direction="vertical" style={{ width: "100%" }} size="middle">
          <Alert type="info" showIcon message={t("查询直接添加。会改数据的接口要回答下面三句：会不会改数据、失败怎么撤、谁审批。")} />
          {shelfMsg && <Alert type="warning" showIcon message={shelfMsg} />}
          <Space direction="vertical" style={{ width: "100%" }} size={4}>
            <Typography.Text strong>{t("AI 帮我找接口")}</Typography.Text>
            <Typography.Text type="secondary">
              {t("AI 只生成只读候选，不会直接上架。候选要先填参数、点测通过，才能勾选。")}
            </Typography.Text>
            <Input.TextArea rows={2} value={aiText} onChange={(e) => setAiText(e.target.value)}
              placeholder={t("用一两句话说明要查什么，例如：查询某车间当天的产量日报，只读。")} style={{ maxWidth: 480 }} />
            <Space wrap>
              <Input addonBefore={t("模型档案")} value={aiModel} onChange={(e) => setAiModel(e.target.value)}
                placeholder="gpt-4o-mini@1.0.0" style={{ width: 340 }} />
              <Button onClick={() => void suggestOps()} loading={aiBusy} disabled={!connectionId}>{t("生成候选接口")}</Button>
            </Space>
            {aiNote && <Typography.Text type="secondary">{aiNote}</Typography.Text>}
          </Space>
          {!ops.length && <Typography.Text type="secondary">{t("还没有接口。在下面填写路径后点添加。")}</Typography.Text>}
          <Form form={opForm} layout="vertical" initialValues={{ method: "GET", data: "$.data", changes_data: "read", approver_role: "business_owner" }}>
            <Space wrap align="start">
              <Form.Item name="title" label={t("给接口起个名字")} rules={[{ required: true }]}>
                <Input placeholder={t("产量日报")} style={{ width: 180 }} />
              </Form.Item>
              <Form.Item name="operation" label={t("英文标识")} rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{1,63}$/, message: t("小写字母开头，仅含 a-z / 0-9 / _") }]}>
                <Input placeholder="daily_report" style={{ width: 180 }} />
              </Form.Item>
              <Form.Item name="method" label={t("方法")}>
                <Select style={{ width: 100 }} options={["GET", "POST"].map((m) => ({ value: m, label: m }))} />
              </Form.Item>
              <Form.Item name="path" label={t("路径")} rules={[{ required: true }]}>
                <Input placeholder="/api/..." style={{ width: 280 }} />
              </Form.Item>
            </Space>
            <Form.Item name="params_text" label={t("参数，每行一个，例如 ckno=V1")}>
              <Input.TextArea rows={3} placeholder={"ckno=V1\nfdrq=2026-11-23"} style={{ maxWidth: 480 }} />
            </Form.Item>
            <Form.Item name="description" label={t("说明")}>
              <Input placeholder={t("给工作台看的一句话")} style={{ maxWidth: 480 }} />
            </Form.Item>
            <Form.Item name="changes_data" label={t("会不会改数据")}>
              <Radio.Group>
                <Radio value="read">{t("只查询")}</Radio>
                <Radio value="write">{t("会改数据")}</Radio>
              </Radio.Group>
            </Form.Item>
            {changesData === "write" && (
              <Space wrap align="start">
                <Form.Item name="compensation_ref" label={t("失败怎么撤")} extra={t("不选就是撤不了，必须先审批。")}>
                  <Select allowClear style={{ width: 320 }} placeholder={t("选择用来撤销的已发布 Tool")}
                    options={(published.data?.items ?? []).flatMap((a) => {
                      const ref = publishedToolRef(a);
                      return ref ? [{ value: ref, label: ref }] : [];
                    })} />
                </Form.Item>
                <Form.Item name="approver_role" label={t("谁审批")} rules={[{ required: true }]}>
                  <Select style={{ width: 180 }} options={[
                    { value: "business_owner", label: t("业务负责人") },
                    { value: "data_owner", label: t("数据负责人") },
                  ]} />
                </Form.Item>
              </Space>
            )}
            <Button type="link" style={{ paddingLeft: 0 }} onClick={() => setShowAdvanced((v) => !v)}>
              {showAdvanced ? t("收起高级") : t("高级：成功条件和数据位置")}
            </Button>
            {showAdvanced && (
              <Space wrap align="start">
                <Form.Item name="success_when" label={t("成功条件")}>
                  <Input placeholder='$.msg == "success"' style={{ width: 220 }} />
                </Form.Item>
                <Form.Item name="data" label={t("数据路径")}>
                  <Input style={{ width: 140 }} />
                </Form.Item>
              </Space>
            )}
            <Space>
              <Button onClick={() => void addOp()}>{t("添加接口")}</Button>
              <Button onClick={() => setTryQueue(ops.filter((o) => !o.passed && Object.values(o.params).every((v) => String(v).trim())).map((o) => o.key))}>
                {t("点测全部")}
              </Button>
            </Space>
          </Form>
          <Table
            rowKey="key"
            size="small"
            pagination={false}
            dataSource={ops}
            columns={[
              {
                title: t("选用"),
                dataIndex: "selected",
                render: (v: boolean, r) => (
                  <input type="checkbox" checked={v} disabled={!r.passed} title={r.passed ? undefined : t("先点测通过才能勾选")}
                    onChange={(e) => {
                      setOps((prev) => prev.map((o) => (o.key === r.key ? { ...o, selected: e.target.checked } : o)));
                    }} />
                ),
              },
              { title: t("操作名"), dataIndex: "operation", render: (v) => <Typography.Text code>{v}</Typography.Text> },
              { title: t("方法"), dataIndex: "method", render: (v) => <Tag>{v}</Tag> },
              { title: t("路径"), dataIndex: "path", render: (v) => <Typography.Text code>{v}</Typography.Text> },
              {
                title: t("个人信息"),
                key: "pii",
                render: (_, r) => r.passed ? (
                  <Radio.Group size="small" value={r.pii === null ? undefined : r.pii}
                    onChange={(e) => {
                      setPiiAck(false);
                      setOps((prev) => prev.map((o) => (
                        o.key === r.key
                          ? { ...o, pii: e.target.value as boolean, classification: e.target.value ? classLevel : o.classification }
                          : o
                      )));
                    }}
                    options={[{ value: false, label: t("不含") }, { value: true, label: t("含") }]} />
                ) : <Typography.Text type="secondary">—</Typography.Text>,
              },
              {
                title: t("参数值"),
                key: "params",
                render: (_, r) => Object.keys(r.params).length ? (
                  <Space direction="vertical" size={2}>
                    {Object.keys(r.params).map((k) => (
                      <Input key={k} size="small" addonBefore={k} value={r.params[k]} style={{ width: 260 }}
                        onChange={(e) => setParam(r.key, k, e.target.value)} />
                    ))}
                  </Space>
                ) : <Typography.Text type="secondary">—</Typography.Text>,
              },
              {
                title: t("操作"),
                key: "ops",
                render: (_, r) => (
                  <Button size="small" onClick={() => void tryOp(r)} disabled={!connectionId}>{t("点测")}</Button>
                ),
              },
            ]}
            expandable={{
              expandedRowRender: (r) => (
                r.sample !== undefined
                  ? <JsonView value={r.sample} />
                  : <Typography.Text type="secondary">{r.tryError || t("尚未点测")}</Typography.Text>
              ),
            }}
          />
          {ops.some((o) => o.selected && o.pii) && (
            <Space direction="vertical">
              <Typography.Text>{t("含个人信息。请确认密级，这类接口不走快速通道。")}</Typography.Text>
              <Select style={{ width: 160 }} value={classLevel}
                onChange={(level: number) => {
                  setClassLevel(level);
                  setOps((prev) => prev.map((o) => (o.selected && o.pii ? { ...o, classification: level } : o)));
                }}
                options={[1, 2, 3, 4].map((n) => ({ value: n, label: t("密级 {0}", [String(n)]) }))} />
              <label>
                <input type="checkbox" checked={piiAck} onChange={(e) => setPiiAck(e.target.checked)} />
                {" "}{t("我已确认密级，可以生成草稿")}
              </label>
            </Space>
          )}
          <Space>
            <Button onClick={() => setStep(1)}>{t("上一步")}</Button>
            <Button type="primary" onClick={() => void persist()} disabled={!ops.some((o) => o.selected)}>
              {t("生成草稿")}
            </Button>
          </Space>
        </Space>
      )}

      {step === 3 && result && (
        <Space direction="vertical" style={{ width: "100%" }} size="middle">
          <Alert type="success" showIcon
            message={t("已落库：连接器 {0}，{1} 个 Tool 草稿", [
              result.connector_instance_id ?? "-",
              String(result.drafts?.length ?? 0),
            ])} />
          {(result.warnings ?? []).map((w) => <Alert key={w} type="warning" message={w} />)}
          <Table
            rowKey="capability_id"
            size="small"
            pagination={false}
            dataSource={result.drafts ?? []}
            columns={[
              { title: t("能力 ID"), dataIndex: "capability_id", render: (v) => <Typography.Text code>{v}</Typography.Text> },
              { title: t("状态"), dataIndex: "state" },
            ]}
          />
          {shelfMsg && <Alert type={checksReady ? "success" : "warning"} showIcon message={shelfMsg} />}
          <Space wrap>
            <Button type="primary" onClick={() => void prepareShelf()}>{t("准备检查")}</Button>
            <Button onClick={() => void runLab()} disabled={!checksReady}>{t("运行自动检查")}</Button>
          </Space>
          <Space wrap align="end">
            <Select
              style={{ width: 280 }}
              placeholder={t("工作台消费方")}
              loading={consumers.loading}
              value={consumerId}
              options={(consumers.data?.items ?? []).map((c) => ({ value: c.id, label: c.client_id }))}
              onChange={setConsumerId}
            />
            <Button type="primary" disabled={!consumerId} onClick={() => consumerId && void giveToWorkbench(consumerId)}>
              {t("发给工作台")}
            </Button>
            {(envWatch ?? "test") === "test" && has("platform_admin") && (
              <Button onClick={() => void releaseTest()}>{t("测试环境全量")}</Button>
            )}
          </Space>
          {(envWatch ?? "test") === "test" ? (
            <Typography.Text type="secondary">
              {t("同一系统会记住上次的工作台。测试环境在审批通过后点「测试环境全量」，不用再去资产页。含个人信息或会改数据的工具不走快速通道，仍要两位负责人分别通过。")}
            </Typography.Text>
          ) : (
            <Typography.Text type="secondary">
              {t("正式环境不在这里发布。审批通过后到资产页做灰度和全量。")}
            </Typography.Text>
          )}
          <Typography.Paragraph>
            <Link to="/approvals">{t("去审批待办")}</Link>
            {" · "}
            <Link to="/assets">{t("去资产与门禁")}</Link>
          </Typography.Paragraph>
          <Button onClick={() => { setStep(0); setResult(null); setConnectionId(null); setShelfMsg(null); setChecksReady(false); }}>{t("再接一个系统")}</Button>
        </Space>
      )}
    </PageCard>
  );
}
