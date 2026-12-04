import { describe, expect, it } from "vitest";
import {
  buildSkillSpec,
  buildWorkflowSpec,
  parseNames,
  publishedToolRef,
  skillProblem,
  workflowProblem,
  type WorkflowSheet,
} from "./confirmSheet";

const base: WorkflowSheet = {
  name: "write_order",
  capability: "agent.ops.write_order",
  description: "写入工单",
  inputs: ["order_id", "reason"],
  readRef: "agent.ops.read_order@1.0.0",
  writeRef: "agent.ops.close_order@1.0.0",
  compensationRef: null,
  approverRole: "business_owner",
  approverCompany: "HQ",
  version: "1.0.0",
};

describe("publishedToolRef", () => {
  it("只对已发布版本返回引用串", () => {
    expect(publishedToolRef({ name: "a.b.c", latest_semver: "1.0.0", latest_state: "active" })).toBe("a.b.c@1.0.0");
    expect(publishedToolRef({ name: "a.b.c", latest_semver: "1.0.0", latest_state: "approved" })).toBe("a.b.c@1.0.0");
    expect(publishedToolRef({ name: "a.b.c", latest_semver: "1.0.0", latest_state: "draft" })).toBeNull();
    expect(publishedToolRef({ name: "a.b.c", latest_semver: null, latest_state: "active" })).toBeNull();
  });

  it("非 tool 资产不能被引用", () => {
    expect(publishedToolRef({ name: "x", type: "skill", latest_semver: "1.0.0", latest_state: "active" })).toBeNull();
  });
});

describe("parseNames", () => {
  it("逗号、中文逗号、换行混用，去空去重", () => {
    expect(parseNames("order_id, reason\n order_id，  shift ")).toEqual(["order_id", "reason", "shift"]);
    expect(parseNames("  \n ")).toEqual([]);
  });
});

describe("buildWorkflowSpec", () => {
  it("有先查、审批、写入、结束四个节点，写节点不可撤销时标记 irreversible", () => {
    const spec = buildWorkflowSpec(base) as { nodes: Array<Record<string, unknown>> };
    expect(spec.nodes.map((n) => n.id)).toEqual(["load", "approve", "write", "done"]);
    expect(spec.nodes[1]).toMatchObject({
      type: "human_task",
      kind: "approve",
      assignee: "role:business_owner@HQ",
    });
    expect(spec.nodes[2]).toMatchObject({ type: "tool", ref: "agent.ops.close_order@1.0.0", irreversible: true });
    expect(spec.nodes[2]).not.toHaveProperty("compensation");
  });

  it("有补偿 Tool 时写节点用 compensation，且没有先查时跳过 load 节点", () => {
    const spec = buildWorkflowSpec({
      ...base,
      readRef: null,
      compensationRef: "agent.ops.reopen_order@1.0.0",
    }) as { nodes: Array<Record<string, unknown>> };
    expect(spec.nodes.map((n) => n.id)).toEqual(["approve", "write", "done"]);
    expect(spec.nodes[1]).toMatchObject({ compensation: "agent.ops.reopen_order@1.0.0" });
    expect(spec.nodes[1]).not.toHaveProperty("irreversible");
  });

  it("输入参数映射为 $input 引用，并生成 input_schema 与固定预算", () => {
    const spec = buildWorkflowSpec(base) as Record<string, unknown> & { nodes: Array<Record<string, unknown>> };
    expect(spec.nodes[0].args).toEqual({ order_id: "$input.order_id", reason: "$input.reason" });
    expect(spec.input_schema).toEqual({
      type: "object",
      properties: { order_id: { type: "string" }, reason: { type: "string" } },
      required: ["order_id", "reason"],
    });
    expect(spec.budget).toEqual({ max_steps: 40, max_llm_calls: 0, timeout_s: 900 });
    expect(spec.version).toBe("1.0.0");
  });
});

describe("workflowProblem", () => {
  it("完整时返回 null", () => {
    expect(workflowProblem(base)).toBeNull();
  });

  it("逐项报错", () => {
    expect(workflowProblem({ ...base, name: "Write" })).not.toBeNull();
    expect(workflowProblem({ ...base, capability: "write" })).not.toBeNull();
    expect(workflowProblem({ ...base, inputs: ["OrderId"] })).not.toBeNull();
    expect(workflowProblem({ ...base, writeRef: null })).not.toBeNull();
    expect(workflowProblem({ ...base, approverCompany: "" })).not.toBeNull();
  });
});

describe("skill 确认单", () => {
  it("名称按 skill-spec 规则校验，至少一个 Tool", () => {
    expect(skillProblem({ name: "ok-skill_1", description: "", tools: ["a.b.c@1.0.0"] })).toBeNull();
    expect(skillProblem({ name: "1bad", description: "", tools: ["a.b.c@1.0.0"] })).not.toBeNull();
    expect(skillProblem({ name: "ok", description: "", tools: [] })).not.toBeNull();
  });

  it("生成的 Spec 只含 name、description、tools", () => {
    expect(buildSkillSpec({ name: "ok", description: "说明", tools: ["a.b.c@1.0.0"] })).toEqual({
      name: "ok",
      description: "说明",
      tools: ["a.b.c@1.0.0"],
    });
  });
});
