import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { session } from "../api";
import { OrgProvider } from "../components";
import { mockApi, page, wrap } from "../test/util";
import type { Me } from "../types";
import { ConsumersPage } from "./Consumers";

const me: Me = {
  id: "u1",
  login_name: "admin",
  display_name: "管理员",
  home_org_id: "o1",
  effective_clearance: 3,
  roles: [{ role: "platform_admin", scope_org_id: "o1" }],
};

describe("消费方调用监测", () => {
  it("打开消费方后看到调用次数、失败率和每日限额", async () => {
    session.set("s");
    mockApi((_method, path) => {
      if (path === "/me") return { body: me };
      if (path === "/orgs") return page([]);
      if (path === "/consumers") {
        return page([{
          id: "k1",
          client_id: "nb-huayao",
          company_id: "c1",
          clearance_cap: 2,
          bind_policy: "app_only",
          status: "active",
          quota: { daily_calls: 1000 },
        }]);
      }
      if (path.startsWith("/usage")) {
        return {
          body: {
            items: [{
              day: "2026-12-05",
              company_id: "c1",
              consumer_id: "k1",
              capability_id: "production.nb_huayao.mp_daily_report",
              calls: 4,
              failed: 1,
              writes: 0,
            }],
          },
        };
      }
      if (path === "/grants") {
        return page([{
          id: "g1",
          asset_id: "a1",
          grantee_type: "consumer",
          grantee_id: "k1",
          env: "test",
          expires_at: "2027-01-01T00:00:00Z",
          status: "active",
        }]);
      }
      if (path === "/assets") return page([{ id: "a1", name: "毛坯日报表" }]);
      return undefined;
    });
    render(wrap(<OrgProvider><ConsumersPage /></OrgProvider>));
    await userEvent.click(await screen.findByText("nb-huayao"));
    expect(await screen.findByText("调用监测")).toBeInTheDocument();
    expect(screen.getByText("production.nb_huayao.mp_daily_report")).toBeInTheDocument();
    expect(screen.getByText("毛坯日报表")).toBeInTheDocument();
    expect(screen.getAllByText("每日调用上限").length).toBeGreaterThan(0);
    expect(screen.getAllByText("4").length).toBeGreaterThan(0);
  });
});
