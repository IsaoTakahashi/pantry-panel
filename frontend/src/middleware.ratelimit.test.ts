// @vitest-environment node
// getClaims() が JWKS で署名を確かめるには crypto.subtle が要る。jsdom には
// ないので node の環境で動かす（jsdom だと /auth/v1/user を呼んでしまう）。
import type { Session } from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSessionCookies } from "@/lib/sessionCookie";

// Supabase Auth の 429・応答の遅れに対する middleware の振る舞いを、実物の
// @supabase/ssr・auth-js で確かめる（Issue #393、proposal の S-4〜S-6・S-9 (b)）。
// middleware.test.ts は createServerClient をモックしているので分けている。
// fetch は vi.stubGlobal で差し替える。auth-js は JWKS をモジュール変数に
// 保持するので、テストごとに vi.resetModules() してから middleware を読み込む。

const SUPABASE_URL = "https://example.supabase.co";

type Route = (url: URL) => Response | Promise<Response>;

let requests: URL[];

function stubSupabase(route: Route) {
  requests = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      requests.push(url);
      return route(url);
    }),
  );
}

function countRequests(path: string): number {
  return requests.filter((url) => url.pathname === path).length;
}

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeSession(expiresInSeconds: number, refreshToken: string): Session {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return {
    access_token: [
      base64url({ alg: "ES256", typ: "JWT", kid: "test-kid" }),
      base64url({ sub: "user-1", exp, role: "authenticated" }),
      "signature",
    ].join("."),
    refresh_token: refreshToken,
    token_type: "bearer",
    expires_in: expiresInSeconds,
    expires_at: exp,
    user: {
      id: "user-1",
      aud: "authenticated",
      app_metadata: {},
      user_metadata: {},
      created_at: new Date(0).toISOString(),
    },
  };
}

function requestWith(path: string, session: Session): NextRequest {
  const cookie = buildSessionCookies(SUPABASE_URL, session)
    .map((c) => `${c.name}=${c.value}`)
    .join("; ");
  return new NextRequest(new URL(path, "https://example.com"), {
    headers: { cookie },
  });
}

// 認証 cookie を書き換える Set-Cookie（新しい値・maxAge 0 の削除のどちらも）。
function authSetCookies(res: Response): string[] {
  return res.headers
    .getSetCookie()
    .filter((line) => line.startsWith("sb-example-auth-token"));
}

function json(body: object, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function loadMiddleware() {
  const { middleware } = await import("./middleware");
  return middleware;
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// S-9 (b)（design D5）
describe("middleware のセッション判定が 5 秒を超える", () => {
  it("5 秒で判定不能として通し、cookie を書き換えず、その後は /token に要求を出さない", async () => {
    stubSupabase((url) =>
      url.pathname === "/auth/v1/token"
        ? json({ message: "upstream unavailable" }, 503)
        : json({}, 404),
    );
    const middleware = await loadMiddleware();

    let settled = false;
    const pending = middleware(
      requestWith("/invite", makeSession(-60, "valid-refresh-token")),
    ).finally(() => {
      settled = true;
    });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(settled).toBe(true);
    const res = await pending;

    expect(res.status).not.toBe(307);
    expect(res.headers.get("location")).toBeNull();
    expect(authSetCookies(res)).toEqual([]);

    const tokenRequestsAtTimeout = countRequests("/auth/v1/token");
    expect(tokenRequestsAtTimeout).toBeGreaterThan(0);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(countRequests("/auth/v1/token")).toBe(tokenRequestsAtTimeout);
  });
});
