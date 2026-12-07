import { describe, expect, it } from "vitest";
import { inferSuccessWhen, sampleHasPii } from "./responseHints";

describe("inferSuccessWhen", () => {
  it("用数字 code", () => {
    expect(inferSuccessWhen({ code: 0, data: [] })).toBe("$.code == 0");
  });

  it("用布尔 success", () => {
    expect(inferSuccessWhen({ success: true })).toBe("$.success == true");
  });

  it("用短消息，跳过像个人信息的值", () => {
    expect(inferSuccessWhen({ msg: "success" })).toBe('$.msg == "success"');
    expect(inferSuccessWhen({ msg: "a@b.co" })).toBeNull();
  });

  it("不是对象时不猜", () => {
    expect(inferSuccessWhen([1, 2])).toBeNull();
    expect(inferSuccessWhen("ok")).toBeNull();
  });
});

describe("sampleHasPii", () => {
  it("认出邮箱、手机号和身份证号", () => {
    expect(sampleHasPii({ user: "a@b.co" })).toBe(true);
    expect(sampleHasPii({ tel: "13800138000" })).toBe(true);
    expect(sampleHasPii({ id: "110101199003078515" })).toBe(true);
    expect(sampleHasPii({ msg: "success" })).toBe(false);
  });
});
