/** 同一连接记住上次的工作台；已覆盖这些工具的授权上限直接沿用，避免每次新建。 */

const KEY = "aip.easy.consumer";

export interface CeilingLike {
  id: string;
  company_id: string;
  asset_ids?: string[];
  asset_set?: { asset_ids?: string[] };
  max_classification: number;
  status?: string | null;
}

export interface GrantLike {
  asset_id: string;
  grantee_type: string;
  grantee_id: string;
  env: string;
  status?: string | null;
}

function readMap(): Record<string, string> {
  try {
    const raw = localStorage.getItem(KEY);
    const parsed = raw ? JSON.parse(raw) as unknown : {};
    if (!parsed || typeof parsed !== "object") return {};
    return parsed as Record<string, string>;
  } catch {
    return {};
  }
}

export function rememberedConsumer(connectionId: string | null): string | null {
  if (!connectionId) return null;
  const id = readMap()[connectionId];
  return id || null;
}

export function rememberConsumer(connectionId: string, consumerId: string): void {
  const all = readMap();
  all[connectionId] = consumerId;
  localStorage.setItem(KEY, JSON.stringify(all));
}

export function ceilingAssetIds(c: CeilingLike): string[] {
  if (c.asset_ids?.length) return c.asset_ids;
  return c.asset_set?.asset_ids ?? [];
}

/** 公司、密级、资产都覆盖时返回该上限；列表按新到旧，命中第一条。 */
export function coveringCeiling(
  ceilings: CeilingLike[],
  companyId: string,
  assetIds: string[],
  minClass: number,
): CeilingLike | null {
  return ceilings.find((c) => (
    (c.status ?? "active") === "active"
    && c.company_id === companyId
    && c.max_classification >= minClass
    && assetIds.every((id) => ceilingAssetIds(c).includes(id))
  )) ?? null;
}

export function alreadyGranted(grants: GrantLike[], assetId: string, consumerId: string, env: string): boolean {
  return grants.some((g) => (
    (g.status ?? "active") === "active"
    && g.asset_id === assetId
    && g.grantee_type === "consumer"
    && g.grantee_id === consumerId
    && g.env === env
  ));
}
