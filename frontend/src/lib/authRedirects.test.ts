import {
  getRedirectUrl,
  unstable_getResponseFromNextConfig,
} from "next/experimental/testing/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { stockItemsLoginRedirects } from "./authRedirects";

const SUPABASE_URL = "https://abcdefghijklmnop.supabase.co";
const COOKIE = "sb-abcdefghijklmnop-auth-token";

async function respond(
  nextConfig: Parameters<
    typeof unstable_getResponseFromNextConfig
  >[0]["nextConfig"],
  path: string,
  cookies?: Record<string, string>,
) {
  return unstable_getResponseFromNextConfig({
    url: `https://example.com${path}`,
    nextConfig,
    cookies,
  });
}

function expectRedirectToLogin(res: Awaited<ReturnType<typeof respond>>) {
  expect(res.status).toBe(307);
  expect(new URL(getRedirectUrl(res) ?? "").pathname).toBe("/login");
}

// sliding-refresh-skip-middleware design.md D2: /stock-items は middleware を
// 通らないので、セッション cookie が無いときの /login への送出は redirects が担う。
describe("stockItemsLoginRedirects", () => {
  const nextConfig = {
    redirects: async () => stockItemsLoginRedirects(SUPABASE_URL),
  };

  it("cookie が無ければ /login へ 307（一時的なリダイレクト）", async () => {
    expectRedirectToLogin(await respond(nextConfig, "/stock-items"));
  });

  it("sb-{ref}-auth-token（分割なし）があればリダイレクトしない", async () => {
    const res = await respond(nextConfig, "/stock-items", { [COOKIE]: "v" });
    expect(res.status).toBe(200);
  });

  it("sb-{ref}-auth-token.0（チャンク分割）だけでもリダイレクトしない", async () => {
    const res = await respond(nextConfig, "/stock-items", {
      [`${COOKIE}.0`]: "v",
    });
    expect(res.status).toBe(200);
  });

  it("別プロジェクトの cookie だけならリダイレクトする", async () => {
    expectRedirectToLogin(
      await respond(nextConfig, "/stock-items", {
        "sb-other-auth-token": "v",
        "sb-other-auth-token.0": "v",
      }),
    );
  });

  it("active-group cookie だけならリダイレクトする", async () => {
    expectRedirectToLogin(
      await respond(nextConfig, "/stock-items", {
        "pantry-panel-active-group": "g",
      }),
    );
  });

  it.each(["/stock-items/abc", "/stock-itemsx", "/login", "/invite"])(
    "%s は cookie が無くても対象外（規則は /stock-items だけ）",
    async (path) => {
      const res = await respond(nextConfig, path);
      expect(res.status).toBe(200);
    },
  );

  it("NEXT_PUBLIC_SUPABASE_URL が未設定なら規則を置かない", async () => {
    expect(stockItemsLoginRedirects(undefined)).toEqual([]);
    expect(stockItemsLoginRedirects("")).toEqual([]);
    expect(stockItemsLoginRedirects("not a url")).toEqual([]);
  });
});

// withSerwist で包まれた実物の next.config.ts に、規則が組み込まれていること。
describe("next.config.ts", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function loadConfig() {
    vi.resetModules();
    return (await import("../../next.config")).default;
  }

  it("cookie が無ければ /stock-items は /login へ送られ、cookie があれば送られない", async () => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", SUPABASE_URL);
    const nextConfig = await loadConfig();

    expectRedirectToLogin(await respond(nextConfig, "/stock-items"));
    const res = await respond(nextConfig, "/stock-items", {
      [`${COOKIE}.0`]: "v",
    });
    expect(res.status).toBe(200);
  });
});
