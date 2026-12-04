# 垂直 Agent（固定流程 Workflow）怎么配

本平台里的「垂直 Agent」= 资产类型 **`workflow`**：步骤由工作流引擎强制执行，上架后版本不可改流程。适合**写操作**与**必须按固定顺序审批**的场景。Skill / 自由 Agent 不能替代这类约束。

设计依据：[architecture.md](../architecture.md) §6.3、§8.1、§8.5；ADR-0003。

## 与 Skill / MCP Tool 的区别

| 形态 | 约束方式 | 典型用途 |
| --- | --- | --- |
| Tool | 单步；写操作走 PDP → 确认 → Runtime | 读数、点调 |
| Skill | 提示词引导模型选工具 | 开放式问答 |
| **Workflow（垂直 Agent）** | DSL 节点顺序 + human_task + 写节点补偿规则 | 下单/改单/报工等必须走审批的写流程 |

## 推荐配置步骤

1. **先上写类 Tool**（`risk_level: write`，`confirm_policy`，有则配 `compensation` Tool），过门禁发布。
2. **新建资产** → 类型选 **「垂直 Agent / Workflow（固定流程）」** → 新建版本（模板含：读 → `human_task` → 写 + `compensation_ref`）。
3. 把模板里的 `ref` 改成已发布的 `capability@version`；`assignee` 改成真实业务角色（如 `role:purchase_manager@VN01`，先在组织页登记业务角色）。
4. 过 G0–G8，Release 的 `exposure` 含 `mcp` / `rest`。
5. **授权**：在「授权」把该 workflow（及内部用到的写 Tool，若需直调）授给消费方；若同一 `client_id` 要拆多条业务线，在「消费方 → Agent Profile」建 Profile，Grant 的 `grantee_type=agent_profile`，调用方令牌带 `agent_profile` 声明。
6. **运行**：消费方 `invoke` / MCP `tools/call`；审批在控制台「审批待办」处理 `human_task` 与工具确认。

## 引擎已具备的能力（无需再开发）

- 步骤日志（`wf_run` / `wf_step`）、租约恢复、Saga 补偿  
- 写 Tool 的确认对象、幂等、对账  
- 污点传播后强制人工确认  
- MCP 异步任务 / `aip.get_run_status`  

## 明确未做（不挡试点）

- 拖拽编辑画布（控制台已有 **只读流程图** 预览；可编辑须另开 ADR）  
- `trigger: schedule|event` 调度器（当前由 API/MCP 触发）  
- 把自由 LLM Agent「自动改写成」固定流程  

演示种子：`tools/seed_agent_platform_ping.py`（联调用垂直 Agent 示例）。
