/** 确认单：运维只选 Tool、填名称和审批人，系统生成 Skill / 垂直 Agent 的 Spec，不用手写 JSON。 */
import { t } from "../i18n";

/** 只有这些状态的 Tool 版本才能被 Skill / 流程引用（G0 要求 approved 及以后）。 */
const PUBLISHED: string[] = ["approved", "canary", "active"];
const IDENT = /^[a-z][a-z0-9_]*$/;
const CAPABILITY = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;
const SKILL_NAME = /^[a-z][a-z0-9_-]{1,63}$/;

export const APPROVER_ROLES = ["business_owner", "data_owner"] as const;

export interface ToolAssetLike {
  name: string;
  type?: string;
  latest_semver?: string | null;
  latest_state?: string | null;
}

/** 已发布的 Tool 才返回引用串 name@semver；草稿或审批中的返回 null。 */
export function publishedToolRef(a: ToolAssetLike): string | null {
  if (a.type !== undefined && a.type !== "tool") return null;
  if (!a.latest_semver || !a.latest_state || !PUBLISHED.includes(a.latest_state)) return null;
  return `${a.name}@${a.latest_semver}`;
}

/** 输入参数：逗号、中文逗号或换行分隔，去空、去重。 */
export function parseNames(text: string): string[] {
  const seen = new Set<string>();
  for (const raw of text.split(/[\n,，]/)) {
    const s = raw.trim();
    if (s) seen.add(s);
  }
  return [...seen];
}

export interface WorkflowSheet {
  name: string;
  capability: string;
  description: string;
  inputs: string[];
  readRef: string | null;
  writeRef: string | null;
  compensationRef: string | null;
  approverRole: string;
  approverCompany: string;
  version: string;
}

export function workflowProblem(s: WorkflowSheet): string | null {
  if (!IDENT.test(s.name)) return t("名称须以小写字母开头，只含小写字母、数字和下划线");
  if (!CAPABILITY.test(s.capability)) return t("能力 ID 须为三段式，如 agent.ops.write_order");
  if (s.inputs.some((n) => !IDENT.test(n))) return t("输入参数名须为小写英文，如 order_id");
  if (!s.writeRef) return t("请选择要写入的 Tool");
  if (!s.approverCompany) return t("请选择审批人所属公司");
  return null;
}

/**
 * 生成 workflow DSL（与 docs/specs/workflow-dsl.schema.json 一致）：
 * [先查] → 人工审批 → 写入 → 结束。写节点无补偿时标记 irreversible，路径上已有审批。
 */
export function buildWorkflowSpec(s: WorkflowSheet): Record<string, unknown> {
  const args = Object.fromEntries(s.inputs.map((n) => [n, `$input.${n}`]));
  const nodes: Record<string, unknown>[] = [];
  if (s.readRef) nodes.push({ id: "load", type: "tool", ref: s.readRef, args, next: "approve" });
  nodes.push({
    id: "approve",
    type: "human_task",
    kind: "approve",
    assignee: `role:${s.approverRole}@${s.approverCompany}`,
    summary: "写操作前须审批",
    next: "write",
  });
  const write: Record<string, unknown> = { id: "write", type: "tool", ref: s.writeRef, args, next: "done" };
  if (s.compensationRef) write.compensation = s.compensationRef;
  else write.irreversible = true;
  nodes.push(write);
  nodes.push({ id: "done", type: "end", output: args });
  return {
    name: s.name,
    capability_id: s.capability,
    description: s.description,
    version: s.version,
    input_schema: {
      type: "object",
      properties: Object.fromEntries(s.inputs.map((n) => [n, { type: "string" }])),
      required: s.inputs,
    },
    budget: { max_steps: 40, max_llm_calls: 0, timeout_s: 900 },
    nodes,
  };
}

export interface SkillSheet {
  name: string;
  description: string;
  tools: string[];
}

export function skillProblem(s: SkillSheet): string | null {
  if (!SKILL_NAME.test(s.name)) return t("名称须以小写字母开头，可用字母、数字、_ 和 -");
  if (!s.tools.length) return t("至少选一个 Tool");
  return null;
}

export function buildSkillSpec(s: SkillSheet): Record<string, unknown> {
  return { name: s.name, description: s.description, tools: s.tools };
}
