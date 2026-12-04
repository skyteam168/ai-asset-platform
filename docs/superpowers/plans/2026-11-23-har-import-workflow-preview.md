# HAR 导入 + Workflow 只读预览

**Goal:** 降低运维门槛：浏览器 HAR → 候选接口点测勾选落库；Workflow DSL 只读流程图预览。

**Architecture:** HAR 解析为与 Postman 同形的 intermediate operations，复用 `build_drafts` / try-operation；落库支持 `include_operations` 勾选。画布用 `@xyflow/react` 只读渲染 DSL `nodes`，不改 ADR-0003 引擎。

**Tech Stack:** FastAPI importer、现有 ApiImport 向导、React Flow MIT。

## Tasks

1. `importer/har.py` + `import_har` + `include_operations` 过滤
2. OpenAPI 路由 `POST /importer/har`；控制台 HAR 格式 + 勾选列
3. `WorkflowFlowPreview` + 资产版本 Spec 页签旁只读预览
4. 测例 / i18n / milestones H60
