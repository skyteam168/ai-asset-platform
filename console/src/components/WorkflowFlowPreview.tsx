/** Workflow DSL 只读流程图预览（architecture.md：不做拖拽画布，仅预览）。 */
import {
  Background,
  Controls,
  MarkerType,
  MiniMap,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Alert, Typography } from "antd";
import { useMemo } from "react";
import { t } from "../i18n";

interface WfNode {
  id?: string;
  type?: string;
  next?: string | string[];
  ref?: string;
  kind?: string;
  summary?: string;
  compensation?: string;
  irreversible?: boolean;
}

function layout(nodes: WfNode[]): { flowNodes: Node[]; edges: Edge[] } {
  const flowNodes: Node[] = [];
  const edges: Edge[] = [];
  const ids = nodes.map((n, i) => String(n.id || `n${i}`));
  nodes.forEach((n, i) => {
    const id = ids[i];
    const typ = n.type || "unknown";
    const labelParts = [typ];
    if (n.ref) labelParts.push(n.ref);
    if (n.kind) labelParts.push(n.kind);
    if (n.summary) labelParts.push(n.summary);
    if (n.compensation) labelParts.push(`comp:${n.compensation}`);
    if (n.irreversible) labelParts.push("irreversible");
    const color =
      typ === "human_task" ? "#fa8c16" : typ === "tool" ? "#1677ff" : typ === "end" ? "#52c41a" : "#8c8c8c";
    flowNodes.push({
      id,
      position: { x: 40 + (i % 4) * 220, y: 40 + Math.floor(i / 4) * 120 },
      data: { label: labelParts.join("\n") },
      style: {
        border: `1px solid ${color}`,
        borderRadius: 8,
        padding: 8,
        fontSize: 12,
        whiteSpace: "pre-wrap",
        minWidth: 140,
        background: "var(--ant-color-bg-container, #141414)",
        color: "var(--ant-color-text, #fff)",
      },
      draggable: false,
      selectable: false,
    });
    const nexts = Array.isArray(n.next) ? n.next : n.next ? [n.next] : [];
    for (const nxt of nexts) {
      if (!nxt || !ids.includes(String(nxt))) continue;
      edges.push({
        id: `${id}->${nxt}`,
        source: id,
        target: String(nxt),
        markerEnd: { type: MarkerType.ArrowClosed },
        style: { stroke: "#8c8c8c" },
      });
    }
  });
  return { flowNodes, edges };
}

export function WorkflowFlowPreview({ spec }: { spec: unknown }) {
  const nodes = useMemo(() => {
    if (!spec || typeof spec !== "object") return [] as WfNode[];
    const raw = (spec as { nodes?: unknown }).nodes;
    return Array.isArray(raw) ? (raw as WfNode[]) : [];
  }, [spec]);

  const { flowNodes, edges } = useMemo(() => layout(nodes), [nodes]);

  if (nodes.length === 0) {
    return <Alert type="info" showIcon message={t("当前 Spec 无 nodes，无法预览流程图")} />;
  }

  return (
    <div>
      <Typography.Paragraph type="secondary" style={{ marginBottom: 8 }}>
        {t("只读流程图预览（由 DSL 自动生成，不可拖拽编辑；发布流程仍以 JSON Spec 与门禁为准）。")}
      </Typography.Paragraph>
      <div style={{ height: 360, border: "1px solid var(--ant-color-border, #303030)", borderRadius: 8 }}>
        <ReactFlow
          nodes={flowNodes}
          edges={edges}
          fitView
          nodesDraggable={false}
          nodesConnectable={false}
          elementsSelectable={false}
          panOnDrag
          zoomOnScroll
          proOptions={{ hideAttribution: true }}
        >
          <Background />
          <Controls showInteractive={false} />
          <MiniMap pannable zoomable />
        </ReactFlow>
      </div>
    </div>
  );
}
