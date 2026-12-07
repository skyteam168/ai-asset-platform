import { afterEach, describe, expect, it } from "vitest";
import {
  alreadyGranted,
  coveringCeiling,
  rememberedConsumer,
  rememberConsumer,
  type CeilingLike,
} from "./shelfReuse";

afterEach(() => localStorage.clear());

describe("rememberConsumer", () => {
  it("按连接记住消费方，互不覆盖", () => {
    rememberConsumer("conn-a", "consumer-1");
    rememberConsumer("conn-b", "consumer-2");
    expect(rememberedConsumer("conn-a")).toBe("consumer-1");
    expect(rememberedConsumer("conn-b")).toBe("consumer-2");
    expect(rememberedConsumer(null)).toBeNull();
  });

  it("坏数据时当作没记住", () => {
    localStorage.setItem("aip.easy.consumer", "not-json");
    expect(rememberedConsumer("conn-a")).toBeNull();
  });
});

describe("coveringCeiling", () => {
  const rows: CeilingLike[] = [
    { id: "old", company_id: "co", asset_ids: ["a"], max_classification: 2, status: "active" },
    { id: "fit", company_id: "co", asset_ids: ["a", "b"], max_classification: 2, status: "active" },
    { id: "revoked", company_id: "co", asset_ids: ["a", "b", "c"], max_classification: 4, status: "revoked" },
    { id: "low", company_id: "co", asset_set: { asset_ids: ["a", "b"] }, max_classification: 1, status: "active" },
  ];

  it("命中第一条已覆盖全部资产且密级够的有效上限", () => {
    expect(coveringCeiling(rows, "co", ["a", "b"], 2)?.id).toBe("fit");
  });

  it("有资产不在任何有效上限里时返回空", () => {
    expect(coveringCeiling(rows, "co", ["a", "c"], 2)).toBeNull();
  });
});

describe("alreadyGranted", () => {
  it("同一资产、消费方、环境的有效授权不再重复发", () => {
    const grants = [{
      asset_id: "a", grantee_type: "consumer", grantee_id: "u", env: "test", status: "active",
    }];
    expect(alreadyGranted(grants, "a", "u", "test")).toBe(true);
    expect(alreadyGranted(grants, "a", "u", "prod")).toBe(false);
    expect(alreadyGranted(
      [{ ...grants[0], status: "revoked" }],
      "a", "u", "test",
    )).toBe(false);
  });
});
