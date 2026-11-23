"""One-shot: vertical Agent / Agent Profile console i18n. Safe to re-run."""

from __future__ import annotations

from pathlib import Path

ADDS: dict[str, tuple[str, str, str]] = {
    "Agent Profile": ("Agent Profile", "Agent Profile", "Agent Profile"),
    "同一消费方下用 Agent Profile 拆不同垂直 Agent 的授权；令牌带 agent_profile 声明后只看到对应 Grant。": (
        "Use Agent Profiles under one consumer to split grants for vertical agents; tokens with agent_profile only see matching grants.",
        "Dùng Agent Profile dưới một consumer để tách Grant cho vertical agent; token có agent_profile chỉ thấy Grant tương ứng.",
        "Use Agent Profiles under one consumer to split grants for vertical agents; tokens with agent_profile only see matching grants.",
    ),
    "尚未登记 Agent Profile": (
        "No Agent Profile registered",
        "Chưa đăng ký Agent Profile",
        "No Agent Profile registered",
    ),
    "删除 Agent Profile {0}？": (
        "Delete Agent Profile {0}?",
        "Xóa Agent Profile {0}?",
        "Delete Agent Profile {0}?",
    ),
    "请先确认没有 Grant 仍指向该 Profile。": (
        "Confirm no Grant still points at this Profile.",
        "Hãy xác nhận không còn Grant trỏ tới Profile này.",
        "Confirm no Grant still points at this Profile.",
    ),
    "已创建 Agent Profile": (
        "Agent Profile created",
        "Đã tạo Agent Profile",
        "Agent Profile created",
    ),
    "字母数字开头，可含 - _": (
        "Start with alphanumeric; may include - _",
        "Bắt đầu bằng chữ/số; có thể có - _",
        "Start with alphanumeric; may include - _",
    ),
    "新建 Profile": ("New Profile", "Tạo Profile", "New Profile"),
    "Tool（单步能力）": ("Tool (single-step)", "Tool (một bước)", "Tool (single-step)"),
    "Skill（引导模型）": ("Skill (guides the model)", "Skill (hướng dẫn mô hình)", "Skill (guides the model)"),
    "垂直 Agent / Workflow（固定流程）": (
        "Vertical Agent / Workflow (fixed flow)",
        "Vertical Agent / Workflow (luồng cố định)",
        "Vertical Agent / Workflow (fixed flow)",
    ),
    "垂直 Agent = 资产类型 workflow：步骤由引擎强制执行，适合写操作与必须审批的固定流程。": (
        "Vertical Agent = asset type workflow: the engine enforces steps; use for writes and approval-bound fixed flows.",
        "Vertical Agent = loại tài sản workflow: engine bắt buộc các bước; dùng cho ghi và luồng cố định cần duyệt.",
        "Vertical Agent = asset type workflow: the engine enforces steps; use for writes and approval-bound fixed flows.",
    ),
    "垂直 Agent 写流程模板：读 → 人工审批 → 写（写节点须有补偿或不可逆声明）。请把 tool ref 换成已发布版本。": (
        "Vertical Agent write template: read → human approval → write (write nodes need compensation or irreversible). Replace tool refs with published versions.",
        "Mẫu ghi Vertical Agent: đọc → duyệt người → ghi (nút ghi cần bồi thường hoặc irreversible). Đổi tool ref sang bản đã phát hành.",
        "Vertical Agent write template: read → human approval → write (write nodes need compensation or irreversible). Replace tool refs with published versions.",
    ),
    "写操作前须业务负责人审批": (
        "Business owner must approve before write",
        "Chủ kinh doanh phải duyệt trước khi ghi",
        "Business owner must approve before write",
    ),
    "写操作垂直 Agent：写 Tool 须 risk_level=write、confirm_policy 与补偿；DSL 写节点须 compensation_ref 或 irreversible，且路径上须有 human_task。": (
        "Write Vertical Agent: write Tools need risk_level=write, confirm_policy and compensation; DSL write nodes need compensation_ref or irreversible, and a human_task on the path.",
        "Vertical Agent ghi: Tool ghi cần risk_level=write, confirm_policy và bồi thường; nút ghi DSL cần compensation_ref hoặc irreversible, và có human_task trên đường đi.",
        "Write Vertical Agent: write Tools need risk_level=write, confirm_policy and compensation; DSL write nodes need compensation_ref or irreversible, and a human_task on the path.",
    ),
    # Orgs CSV 导入残留键（与 OSS 组织导入一并补齐）
    "{0}：新建 {1}，已存在 {2}，错误 {3}": (
        "{0}: created {1}, existing {2}, errors {3}",
        "{0}: tạo {1}, đã có {2}, lỗi {3}",
        "{0}: created {1}, existing {2}, errors {3}",
    ),
    "绑定": ("Bind", "Liên kết", "Bind"),
    "部门": ("Department", "Phòng ban", "Department"),
    "集团": ("Group", "Tập đoàn", "Group"),
    "预览": ("Preview", "Xem trước", "Preview"),
}


def main() -> None:
    root = Path(__file__).resolve().parents[1]
    targets = [
        (root / "console/src/locales/en-US.ts", 0),
        (root / "console/src/locales/vi-VN.ts", 1),
        (root / "console/src/locales/km-KH.ts", 2),
    ]
    for path, idx in targets:
        text = path.read_text(encoding="utf-8")
        lines: list[str] = []
        for zh, vals in ADDS.items():
            if f"{zh!r}" in text or f'"{zh}"' in text:
                continue
            lines.append(f'  "{zh}": {vals[idx]!r},')
        if not lines:
            print(f"skip {path.name}: all present")
            continue
        # Insert before closing `};`
        marker = "\n};\n"
        if not text.endswith("};\n") and not text.rstrip().endswith("};"):
            raise SystemExit(f"unexpected footer in {path}")
        insert = "\n".join(lines) + "\n"
        if text.endswith("};\n"):
            text = text[: -len("};\n")] + insert + "};\n"
        else:
            text = text.rstrip()[:-2] + "\n" + insert + "};\n"
        path.write_text(text, encoding="utf-8")
        print(f"patched {path.name}: +{len(lines)}")


if __name__ == "__main__":
    main()
