import { stringToBase64URL } from "@supabase/ssr";
import { describe, expect, it } from "vitest";
import { shouldRefreshAccessToken } from "./tokenRefresh";

function jwt(payload: unknown): string {
  return `h.${stringToBase64URL(JSON.stringify(payload))}.s`;
}

// sliding-refresh-skip-middleware design.md D5: 発行から有効期限の半分以上
// たっていれば更新が必要（now - iat >= (exp - iat) / 2）。時刻は秒で渡す。
describe("shouldRefreshAccessToken", () => {
  const iat = 1_800_000_000;

  it.each([
    ["有効期限 3600 秒", 3600],
    ["有効期限 172800 秒（48h）", 172_800],
  ])("%s: 半分の 1 秒前は不要、ちょうど半分と過ぎたあとは必要", (_l, ttl) => {
    const token = jwt({ iat, exp: iat + ttl });
    const half = iat + ttl / 2;

    expect(shouldRefreshAccessToken(token, half - 1)).toBe(false);
    expect(shouldRefreshAccessToken(token, half)).toBe(true);
    expect(shouldRefreshAccessToken(token, half + 1)).toBe(true);
  });

  it("発行直後は不要", () => {
    expect(shouldRefreshAccessToken(jwt({ iat, exp: iat + 3600 }), iat)).toBe(
      false,
    );
  });

  it("期限切れ（now >= exp）は必要", () => {
    const token = jwt({ iat, exp: iat + 3600 });

    expect(shouldRefreshAccessToken(token, iat + 3600)).toBe(true);
    expect(shouldRefreshAccessToken(token, iat + 7200)).toBe(true);
  });

  it("ミリ秒を渡した取り違えは「期限切れ = 必要」になり、不要にはならない", () => {
    const token = jwt({ iat, exp: iat + 3600 });

    expect(shouldRefreshAccessToken(token, iat * 1000)).toBe(true);
  });

  it.each([
    ["iat が無い", jwt({ exp: iat + 3600 })],
    ["exp が無い", jwt({ iat })],
    ["トークンが壊れている", "tok"],
    ["payload が壊れている", "h.!!!.s"],
    ["exp <= iat（不正な値）", jwt({ iat, exp: iat })],
  ])("%s場合は不要", (_l, token) => {
    expect(shouldRefreshAccessToken(token, iat + 10_000_000)).toBe(false);
  });
});
