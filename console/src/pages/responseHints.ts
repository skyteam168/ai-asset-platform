/** 从点测回来的 JSON 推断成功条件，并发现明显的个人信息。不调用模型。 */

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const PHONE = /(?<!\d)1[3-9]\d{9}(?!\d)/;
const ID_CARD = /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?!\d)/;

export function sampleHasPii(sample: unknown): boolean {
  const text = JSON.stringify(sample ?? "");
  return EMAIL.test(text) || PHONE.test(text) || ID_CARD.test(text);
}

/** 只认常见的 code / msg / success。认不出就返回 null，留给人手填。 */
export function inferSuccessWhen(sample: unknown): string | null {
  if (!sample || typeof sample !== "object" || Array.isArray(sample)) return null;
  const row = sample as Record<string, unknown>;
  if (typeof row.code === "number" || (typeof row.code === "string" && /^-?\d+$/.test(row.code))) {
    return `$.code == ${row.code}`;
  }
  if (row.success === true || row.success === false) return `$.success == ${row.success}`;
  for (const key of ["msg", "message", "status"]) {
    const value = row[key];
    if (typeof value !== "string" || !value || value.length > 40 || sampleHasPii(value)) continue;
    return `$.${key} == ${JSON.stringify(value)}`;
  }
  return null;
}
