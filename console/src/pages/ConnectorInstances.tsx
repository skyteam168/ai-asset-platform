import { Alert, Button, Drawer, Form, Input, InputNumber, Modal, Select, Space, Switch, Table, Tag, Typography, message } from "antd";
import { useMemo, useState } from "react";
import { del, get, post, put, type Page } from "../api";
import { useAuth } from "../auth";
import { JsonInput, jsonRule, JsonView, matches, OrgName, PAGINATION, parseJson, StateTag, Toolbar } from "../components";
import { ListTable } from "../ListTable";
import { useAction, useLoad } from "../hooks";
import type { Connection, ConnectorInstance } from "../types";
import { t } from "../i18n";
import { ApiImportDrawer } from "./ApiImport";

type Kind = ConnectorInstance["kind"];

const KIND_LABEL: Record<Kind, string> = {
  declarative: t("声明式 REST"),
  kb: t("知识库"),
  mock: t("Mock"),
  upstream_mcp: t("上游 MCP"),
  sql_readonly: t("数据库只读"),
};

/** 各类 Connector 的 config 起点（与 connectors/ 下各实现读取的键一致）。 */
export const CONFIG_TEMPLATE: Record<Kind, unknown> = {
  declarative: {
    operations: [{
      connector: "mes_vn01", operation: "query_work_orders", mode: "read",
      request: { method: "GET", path: "/api/work-orders", query: { factory: "{{ args.factory_id }}" } },
      response: { data: "$.items[*]" },
    }],
  },
  kb: { paths: {} },
  mock: { operations: { query_work_orders: { response: { items: [] } } } },
  upstream_mcp: { mcp_path: "/mcp", tools_manifest_hash: "" },
  sql_readonly: {},
};

interface SqlTemplate {
  id: string;
  template_key: string;
  engine: string;
  statement: string;
  status: string;
  max_rows: number;
}

interface CatalogColumn {
  id: string;
  table_schema: string;
  table_name: string;
  column_name: string;
  data_type: string;
  business_name: string;
  filterable: boolean;
  sensitive: boolean;
}

interface ParamRow {
  name: string;
  type: "string" | "integer" | "number" | "boolean";
  sample: string;
}

function paramNames(statement: string): string[] {
  const names: string[] = [];
  const re = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  for (let m = re.exec(statement); m; m = re.exec(statement)) {
    if (!names.includes(m[1])) names.push(m[1]);
  }
  return names;
}

function syncParams(statement: string, prev: ParamRow[]): ParamRow[] {
  return paramNames(statement).map(
    (name) => prev.find((p) => p.name === name) ?? { name, type: "string", sample: "" },
  );
}

function coerceSample(row: ParamRow): unknown {
  if (row.type === "integer") return Number.parseInt(row.sample, 10);
  if (row.type === "number") return Number(row.sample);
  if (row.type === "boolean") return row.sample === "true" || row.sample === "1";
  return row.sample;
}

export function ConnectorInstancesTab({ connections }: { connections: Connection[] }) {
  const { has } = useAuth();
  const list = useLoad(() => get<Page<ConnectorInstance>>("/connector-instances"), []);
  const [open, setOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [sqlInst, setSqlInst] = useState<ConnectorInstance | null>(null);
  const [kw, setKw] = useState("");
  const byId = new Map(connections.map((c) => [c.id, c]));
  const dev = has("platform_admin", "asset_developer");
  const act = useAction();
  return (
    <>
      <Toolbar placeholder={t("名称 / 类型")} onSearch={setKw}
        actions={dev && (
          <Space>
            <Button onClick={() => setOpen(true)}>{t("新建连接器实例")}</Button>
            <Button onClick={() => setImporting(true)}>{t("API 导入")}</Button>
          </Space>
        )} />
      {list.error && <Alert type="error" message={list.error} />}
      <ListTable<ConnectorInstance> pagination={PAGINATION} rowKey="id" loading={list.loading}
        dataSource={(list.data?.items ?? []).filter((c) => matches(c, kw, ["name", "kind"]))}
        expandable={{ expandedRowRender: (c) => <JsonView value={c.config} /> }}
        columns={[
          { title: t("名称"), dataIndex: "name", render: (v: string) => <Typography.Text strong>{v}</Typography.Text> },
          { title: t("类型"), dataIndex: "kind", render: (k: Kind) => <Tag>{KIND_LABEL[k] ?? k}</Tag> },
          { title: t("系统连接"), dataIndex: "system_connection_id", render: (id: string | null) => {
            const c = id ? byId.get(id) : undefined;
            return c ? `${c.system_key}（${c.env}）` : id ? <Typography.Text type="secondary">{id.slice(0, 8)}…</Typography.Text> : "-";
          } },
          { title: t("公司"), dataIndex: "company_id", render: (v) => <OrgName id={v} /> },
          { title: t("并发 / 速率 / 突发"), key: "limits", render: (_, c) => `${c.concurrency ?? "-"} / ${c.rate_per_s ?? "-"} / ${c.burst ?? "-"}` },
          { title: t("状态"), dataIndex: "status", render: (v) => (v ? <StateTag state={v} /> : "-") },
          {
            title: t("操作"), key: "ops", width: 200,
            render: (_, c) => (
              <Space>
                {c.kind === "sql_readonly" && dev && (
                  <Button size="small" type="link" onClick={() => setSqlInst(c)}>{t("SQL 模板")}</Button>
                )}
                {dev && (
                  <Button size="small" type="link" danger onClick={() => Modal.confirm({
                    title: t("删除连接器实例？"),
                    content: t("将同时删除该实例下的 SQL 模板；引用该实例的 Tool 发布快照需重新发布。"),
                    okButtonProps: { danger: true },
                    onOk: async () => {
                      if (await act(() => del(`/connector-instances/${c.id}`), t("已删除连接器实例"))) list.reload();
                    },
                  })}>{t("删除")}</Button>
                )}
              </Space>
            ),
          },
        ]} />
      <NewConnector open={open} connections={connections} onClose={() => setOpen(false)} onDone={list.reload} />
      <ApiImportDrawer open={importing} connections={connections} onClose={() => setImporting(false)} onDone={list.reload} />
      <SqlTemplatesDrawer inst={sqlInst} onClose={() => setSqlInst(null)} />
    </>
  );
}

function NewConnector(p: { open: boolean; connections: Connection[]; onClose: () => void; onDone: () => void }) {
  const [form] = Form.useForm();
  const act = useAction();
  const kind = Form.useWatch("kind", form) as Kind | undefined;
  return (
    <Modal open={p.open} title={t("新建连接器实例")} width={720} onCancel={p.onClose} onOk={() => form.submit()} destroyOnClose>
      <Form form={form} layout="vertical" preserve={false}
        initialValues={{ kind: "declarative", concurrency: 8, rate_per_s: 20, burst: 40, config: JSON.stringify(CONFIG_TEMPLATE.declarative, null, 2) }}
        onValuesChange={(changed) => {
          if (changed.kind) form.setFieldValue("config", JSON.stringify(CONFIG_TEMPLATE[changed.kind as Kind], null, 2));
        }}
        onFinish={async (v) => {
          const body = {
            name: v.name, kind: v.kind, system_connection_id: v.system_connection_id ?? null,
            config: v.kind === "sql_readonly" ? {} : parseJson(v.config),
            concurrency: v.concurrency, rate_per_s: v.rate_per_s, burst: v.burst,
          };
          if (await act(() => post("/connector-instances", body), t("已登记"))) { p.onClose(); p.onDone(); }
        }}>
        <Space style={{ display: "flex" }} align="start">
          <Form.Item name="name" label={t("名称")} style={{ width: 260 }}
            rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{2,63}$/, message: t("小写字母开头，仅含 a-z / 0-9 / _") }]}>
            <Input placeholder="mes_vn01" />
          </Form.Item>
          <Form.Item name="kind" label={t("类型")}>
            <Select style={{ width: 160 }} options={(Object.keys(KIND_LABEL) as Kind[]).map((k) => ({ value: k, label: KIND_LABEL[k] }))} />
          </Form.Item>
        </Space>
        <Form.Item name="system_connection_id" label={t("系统连接")}
          rules={[{ required: kind !== "mock", message: t("非 mock Connector 必须绑定系统连接") }]}>
          <Select allowClear options={p.connections.map((c) => ({ value: c.id, label: `${c.system_key}（${c.env}） · ${c.base_url}` }))} />
        </Form.Item>
        <Space style={{ display: "flex" }} align="start">
          <Form.Item name="concurrency" label={t("并发上限")}><InputNumber min={1} max={256} /></Form.Item>
          <Form.Item name="rate_per_s" label={t("每秒速率")}><InputNumber min={0.1} step={1} /></Form.Item>
          <Form.Item name="burst" label={t("突发")}><InputNumber min={1} /></Form.Item>
        </Space>
        {kind !== "sql_readonly" && (
          <Form.Item name="config" label={t("配置（JSON）")} rules={[{ required: true }, jsonRule]}>
            <JsonInput rows={12} />
          </Form.Item>
        )}
        {kind === "sql_readonly" && (
          <Alert type="info" showIcon message={t("数据库只读：登记后在「SQL 模板」中添加参数化 SELECT，禁止写库。")} />
        )}
      </Form>
    </Modal>
  );
}

function SqlTemplatesDrawer({ inst, onClose }: { inst: ConnectorInstance | null; onClose: () => void }) {
  const act = useAction();
  const templates = useLoad(
    () => (inst ? get<{ items: SqlTemplate[] }>(`/connector-instances/${inst.id}/sql-templates`) : Promise.reject(new Error("n/a"))),
    [inst?.id],
  );
  const catalog = useLoad(
    () => (inst ? get<{ items: CatalogColumn[] }>(`/connector-instances/${inst.id}/sql-catalog`) : Promise.reject(new Error("n/a"))),
    [inst?.id],
  );
  const [form] = Form.useForm();
  const [filter, setFilter] = useState("");
  const [params, setParams] = useState<ParamRow[]>([]);
  const [sample, setSample] = useState<Record<string, unknown>[]>([]);
  const [draftId, setDraftId] = useState<string | null>(null);
  const columns = catalog.data?.items ?? [];
  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return columns;
    return columns.filter((c) =>
      `${c.table_schema}.${c.table_name}.${c.column_name} ${c.business_name}`.toLowerCase().includes(q),
    );
  }, [columns, filter]);

  const saveNote = async (row: CatalogColumn, patch: Partial<CatalogColumn>) => {
    const next = { ...row, ...patch };
    if (await act(() => put(`/sql-catalog/${row.id}`, {
      business_name: next.business_name,
      filterable: next.filterable,
      sensitive: next.sensitive,
    }))) catalog.reload();
  };

  return (
    <Drawer open={Boolean(inst)} width={960} title={inst ? t("SQL 模板 · {0}", [inst.name]) : ""} onClose={onClose} destroyOnClose>
      {inst && (
        <Space direction="vertical" style={{ width: "100%" }} size="large">
          <Alert type="info" showIcon message={t("从表字段里标业务名，用参数行填写试跑值。认对结果后生成工具草稿，不用写 JSON。")} />
          <Space>
            <Button onClick={async () => {
              const out = await act(() => post<{ column_count: number }>(`/connector-instances/${inst.id}/sql-catalog/refresh`));
              if (out) {
                catalog.reload();
                message.success(t("已读取 {0} 列", [out.column_count]));
              }
            }}>{t("读取表结构")}</Button>
            <Input placeholder={t("筛选表或列")} value={filter} onChange={(e) => setFilter(e.target.value)} style={{ width: 240 }} />
          </Space>
          {columns.length === 0 && <Alert type="warning" showIcon message={t("还没有表结构。先点读取。")} />}
          {columns.length > 0 && (
            <Table<CatalogColumn>
              size="small" rowKey="id" pagination={{ pageSize: 8 }}
              dataSource={shown}
              columns={[
                { title: t("表"), render: (_, r) => `${r.table_schema}.${r.table_name}`, width: 220 },
                { title: t("列"), dataIndex: "column_name", width: 140 },
                { title: t("类型"), dataIndex: "data_type", width: 110 },
                {
                  title: t("业务名"),
                  render: (_, r) => (
                    <Input
                      defaultValue={r.business_name}
                      onBlur={(e) => {
                        if (e.target.value !== r.business_name) void saveNote(r, { business_name: e.target.value });
                      }}
                    />
                  ),
                },
                {
                  title: t("可作条件"), width: 90,
                  render: (_, r) => <Switch checked={r.filterable} onChange={(v) => void saveNote(r, { filterable: v })} />,
                },
                {
                  title: t("敏感"), width: 80,
                  render: (_, r) => <Switch checked={r.sensitive} onChange={(v) => void saveNote(r, { sensitive: v })} />,
                },
              ]}
            />
          )}
          {templates.error && <Alert type="error" message={templates.error} />}
          <ListTable<SqlTemplate>
            rowKey="id" size="small" loading={templates.loading} pagination={false}
            dataSource={templates.data?.items ?? []}
            columns={[
              { title: t("模板键"), dataIndex: "template_key" },
              { title: t("引擎"), dataIndex: "engine", width: 90 },
              { title: t("状态"), dataIndex: "status", width: 90, render: (v) => <StateTag state={v} /> },
              {
                title: t("操作"), key: "ops", width: 100,
                render: (_, r) => (
                  <Button size="small" type="link" disabled={r.status === "active"} onClick={async () => {
                    if (await act(() => post(`/sql-templates/${r.id}/activate`), t("已激活"))) templates.reload();
                  }}>{t("激活")}</Button>
                ),
              },
            ]}
          />
          <Form form={form} layout="vertical" initialValues={{ engine: "postgres", max_rows: 200, statement: "" }}
            onValuesChange={(_, all) => setParams((prev) => syncParams(String(all.statement ?? ""), prev))}>
            <Typography.Title level={5}>{t("新建模板")}</Typography.Title>
            <Space style={{ display: "flex" }} align="start">
              <Form.Item name="template_key" label={t("模板键")} rules={[{ required: true, pattern: /^[a-z][a-z0-9_]{1,63}$/ }]} style={{ width: 200 }}>
                <Input placeholder="order_list" />
              </Form.Item>
              <Form.Item name="engine" label={t("引擎")}>
                <Select style={{ width: 140 }} options={[{ value: "postgres", label: "postgres" }, { value: "mysql", label: "mysql" }]} />
              </Form.Item>
              <Form.Item name="max_rows" label={t("最大行数")}><InputNumber min={1} max={1000} /></Form.Item>
            </Space>
            <Form.Item name="statement" label={t("SQL（命名参数 :name）")} rules={[{ required: true, min: 8 }]}>
              <Input.TextArea rows={4} placeholder="SELECT wo_no FROM v_wo WHERE plant = :plant" />
            </Form.Item>
            {params.map((row, i) => (
              <Space key={row.name} style={{ display: "flex", marginBottom: 8 }} align="center">
                <Input value={row.name} disabled style={{ width: 160 }} />
                <Select
                  value={row.type} style={{ width: 120 }}
                  options={[
                    { value: "string", label: t("文本") },
                    { value: "integer", label: t("整数") },
                    { value: "number", label: t("小数") },
                    { value: "boolean", label: t("是否") },
                  ]}
                  onChange={(type: ParamRow["type"]) => setParams((prev) => prev.map((p, j) => j === i ? { ...p, type } : p))}
                />
                <Input
                  placeholder={t("试跑值")} value={row.sample} style={{ width: 200 }}
                  onChange={(e) => setParams((prev) => prev.map((p, j) => j === i ? { ...p, sample: e.target.value } : p))}
                />
              </Space>
            ))}
            <Button type="primary" onClick={async () => {
              const v = await form.validateFields();
              const created = await act(() => post<{ id: string }>(`/connector-instances/${inst.id}/sql-templates`, {
                template_key: v.template_key,
                engine: v.engine,
                statement: v.statement,
                params: params.map((p) => ({ name: p.name, type: p.type, required: true })),
                max_rows: v.max_rows,
                explain_cost_cap: 1_000_000,
              }), t("已创建草稿"));
              if (!created) return;
              setDraftId(created.id);
              templates.reload();
              const tried = await act(() => post<{ row_count: number; sample: Record<string, unknown>[] }>(
                `/sql-templates/${created.id}/try`,
                { params: Object.fromEntries(params.map((p) => [p.name, coerceSample(p)])) },
              ));
              if (tried) setSample(tried.sample ?? []);
            }}>{t("保存并试跑")}</Button>
          </Form>
          {sample.length > 0 && (
            <>
              <Typography.Title level={5}>{t("试跑样例")}</Typography.Title>
              <Table
                size="small" pagination={false}
                dataSource={sample.map((row, i) => ({ ...row, key: i }))}
                columns={Object.keys(sample[0]).map((key) => ({ title: key, dataIndex: key }))}
              />
            </>
          )}
          {draftId && (
            <Form layout="vertical" onFinish={async (v) => {
              await act(() => post(`/sql-templates/${draftId}/promote`, {
                domain: v.domain, system: v.system, title: v.title, description: v.description,
              }), t("已生成工具草稿"));
            }}>
              <Typography.Title level={5}>{t("生成工具草稿")}</Typography.Title>
              <Space style={{ display: "flex" }} align="start">
                <Form.Item name="domain" label={t("领域")} rules={[{ required: true, pattern: /^[a-z][a-z0-9_]*$/ }]}>
                  <Input placeholder="production" />
                </Form.Item>
                <Form.Item name="system" label={t("系统标识段")} rules={[{ required: true, pattern: /^[a-z][a-z0-9_]*$/ }]}>
                  <Input placeholder="erp" />
                </Form.Item>
                <Form.Item name="title" label={t("工具标题")} rules={[{ required: true }]}>
                  <Input />
                </Form.Item>
              </Space>
              <Form.Item name="description" label={t("说明")} rules={[{ required: true, min: 20 }]}>
                <Input.TextArea rows={2} placeholder={t("说明至少 20 字，写清给谁用、查什么。")} />
              </Form.Item>
              <Button htmlType="submit">{t("生成工具草稿")}</Button>
            </Form>
          )}
        </Space>
      )}
    </Drawer>
  );
}
