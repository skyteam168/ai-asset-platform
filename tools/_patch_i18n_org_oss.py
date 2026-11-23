"""One-shot: append Orgs/OSS i18n keys. Safe to re-run (skips existing)."""

from __future__ import annotations

from pathlib import Path

ADDS: dict[str, tuple[str, str, str]] = {
    "组织与部门在本平台维护；集团 OSS / OIDC 只用于登录身份，不自动同步外部部门或角色。": (
        "Organizations and departments are maintained in this platform; corporate OSS/OIDC is for login identity only and does not sync external departments or roles.",
        "Tổ chức và phòng ban được duy trì trên nền tảng này; OSS/OIDC tập đoàn chỉ dùng cho danh tính đăng nhập, không đồng bộ phòng ban/vai trò bên ngoài.",
        "Organizations and departments are maintained here; corporate OSS/OIDC is login identity only and does not sync external departments or roles.",
    ),
    "企业登录（OIDC）已启用{0}。导入用户时可填 external_id 完成绑定。": (
        "Enterprise login (OIDC) is enabled{0}. Fill external_id when importing users to bind.",
        "Đăng nhập doanh nghiệp (OIDC) đã bật{0}. Điền external_id khi nhập người dùng để liên kết.",
        "Enterprise login (OIDC) is enabled{0}. Fill external_id when importing users to bind.",
    ),
    "（当前为 stub）": (" (currently stub)", " (đang stub)", " (currently stub)"),
    "企业登录未启用：在部署环境配置 AIP_OIDC_* 后，登录页会出现「企业登录」。": (
        "Enterprise login is off: set AIP_OIDC_* in the deploy environment to show Enterprise login on the login page.",
        "Đăng nhập doanh nghiệp chưa bật: cấu hình AIP_OIDC_* trên môi trường triển khai để hiện nút trên trang đăng nhập.",
        "Enterprise login is off: set AIP_OIDC_* in deploy env to show Enterprise login on the login page.",
    ),
    "导入组织": ("Import orgs", "Nhập tổ chức", "Import orgs"),
    "新建分公司": ("New company", "Tạo công ty", "New company"),
    "新建部门": ("New department", "Tạo phòng ban", "New department"),
    "请先在左侧选中分公司或部门，再点「新建部门」。": (
        "Select a company or department on the left, then click New department.",
        "Chọn công ty hoặc phòng ban bên trái, rồi bấm Tạo phòng ban.",
        "Select a company or department on the left, then click New department.",
    ),
    "团队": ("Team", "Nhóm", "Team"),
    "在 {0} 下新建{1}": ("Create {1} under {0}", "Tạo {1} dưới {0}", "Create {1} under {0}"),
    "部门/团队": ("department/team", "phòng ban/nhóm", "department/team"),
    "如 仓储部": ("e.g. Warehouse", "vd. Kho", "e.g. Warehouse"),
    "导入用户（含 OSS 绑定）": ("Import users (OSS bind)", "Nhập người dùng (gắn OSS)", "Import users (OSS bind)"),
    "企业身份绑定": ("Enterprise identity", "Danh tính doanh nghiệp", "Enterprise identity"),
    "绑定集团 OSS / OIDC 的用户唯一标识（如 sub）。登录时只验身份，不读取外部部门或角色。": (
        "Bind the corporate OSS/OIDC subject (e.g. sub). Login verifies identity only; external departments/roles are not read.",
        "Liên kết định danh OSS/OIDC (vd. sub). Đăng nhập chỉ xác minh danh tính; không đọc phòng ban/vai trò bên ngoài.",
        "Bind corporate OSS/OIDC subject (e.g. sub). Login verifies identity only; no external departments/roles.",
    ),
    "尚未绑定企业身份": ("No enterprise identity bound", "Chưa gắn danh tính doanh nghiệp", "No enterprise identity bound"),
    "外部标识": ("External id", "Định danh ngoài", "External id"),
    "解绑 {0}？": ("Unbind {0}?", "Gỡ {0}?", "Unbind {0}?"),
    "已解绑": ("Unbound", "Đã gỡ", "Unbound"),
    "解绑": ("Unbind", "Gỡ liên kết", "Unbind"),
    "OSS / IdP 用户 sub": ("OSS / IdP user sub", "sub người dùng OSS/IdP", "OSS / IdP user sub"),
    "可选列 external_provider（默认 oidc）、external_id：导入时绑定集团统一身份，便于企业登录。": (
        "Optional columns external_provider (default oidc) and external_id bind corporate identity on import for SSO.",
        "Cột tùy chọn external_provider (mặc định oidc) và external_id gắn danh tính tập đoàn khi nhập để SSO.",
        "Optional columns external_provider (default oidc) and external_id bind corporate identity on import for SSO.",
    ),
    "{0}：新建 {1}，绑定更新 {2}，已存在 {3}，错误 {4}；批次 {5}": (
        "{0}: created {1}, bind updates {2}, unchanged {3}, errors {4}; batch {5}",
        "{0}: tạo {1}, cập nhật gắn {2}, đã có {3}, lỗi {4}; lô {5}",
        "{0}: created {1}, bind updates {2}, unchanged {3}, errors {4}; batch {5}",
    ),
    "批量导入组织（CSV）": ("Import organizations (CSV)", "Nhập tổ chức (CSV)", "Import organizations (CSV)"),
    "已导入组织": ("Organizations imported", "Đã nhập tổ chức", "Organizations imported"),
    "在本平台创建分公司/部门/团队。type=company|department|team；parent_code 为已有或本批上级编码。": (
        "Create companies/departments/teams here. type=company|department|team; parent_code is an existing or earlier-in-batch code.",
        "Tạo công ty/phòng ban/nhóm tại đây. type=company|department|team; parent_code là mã đã có hoặc xuất hiện trước trong lô.",
        "Create companies/departments/teams here. type=company|department|team; parent_code is an existing or earlier-in-batch code.",
    ),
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
                # already present as key
                if zh in text:
                    continue
            lines.append(f"  {zh!r}: {vals[idx]!r},")
        if not lines:
            print(f"{path.name}: ok")
            continue
        pos = text.rfind("};")
        path.write_text(text[:pos] + "\n".join(lines) + "\n" + text[pos:], encoding="utf-8")
        print(f"{path.name}: +{len(lines)}")


if __name__ == "__main__":
    main()
