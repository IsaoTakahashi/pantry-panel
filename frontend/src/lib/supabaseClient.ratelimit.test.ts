import type { Session } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildSessionCookies } from "./sessionCookie";

// ブラウザの refreshAccessToken() が Supabase Auth の 429 で `offline` を返し、
// cookie のセッションを残すことを、実物の @supabase/ssr・auth-js で確かめる
// （Issue #393、proposal の S-7）。supabaseClient.test.ts は createBrowserClient
// をモックしているので分けている。
//
// auth-js は更新が一時障害で失敗すると 30 秒に収まるまで再試行し、失敗した
// 結果を同じリフレッシュトークンについて 60 秒保持する。偽の時計で進める。

const SUPABASE_URL = "https://example.supabase.co";
const COOKIE_PREFIX = "sb-example-auth-token";

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeSession(expiresInSeconds: number, refreshToken: string): Session {
  const exp = Math.floor(Date.now() / 1000) + expiresInSeconds;
  return {
    access_token: [
      base64url({ alg: "HS256", typ: "JWT" }),
      base64url({ sub: "user-1", exp, role: "authenticated", refreshToken }),
      base64url({ sig: "test" }),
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

function sessionCookieNames(): string[] {
  return document.cookie
    .split("; ")
    .map((pair) => pair.split("=")[0])
    .filter((name) => name.startsWith(COOKIE_PREFIX));
}

function clearSessionCookies() {
  for (const name of sessionCookieNames()) {
    // biome-ignore lint/suspicious/noDocumentCookie: @supabase/ssr のブラウザ用クライアントが読む cookie をテストが片付ける
    document.cookie = `${name}=; path=/; max-age=0`;
  }
}

let rateLimitActive: boolean;
let rotated: Session;

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers();
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL;
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  vi.spyOn(console, "warn").mockImplementation(() => {});
  rateLimitActive = true;
  rotated = makeSession(3600, "rotated-refresh-token");
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(input instanceof Request ? input.url : input);
      if (url.pathname !== "/auth/v1/token") {
        return new Response("{}", { status: 404 });
      }
      return rateLimitActive
        ? new Response(
            JSON.stringify({
              code: "over_request_rate_limit",
              message: "Request rate limit reached",
            }),
            { status: 429, headers: { "content-type": "application/json" } },
          )
        : new Response(JSON.stringify(rotated), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
    }),
  );
  clearSessionCookies();
  for (const { name, value } of buildSessionCookies(
    SUPABASE_URL,
    makeSession(-60, "valid-refresh-token"),
  )) {
    // biome-ignore lint/suspicious/noDocumentCookie: @supabase/ssr のブラウザ用クライアントが読む cookie をテストが用意する
    document.cookie = `${name}=${value}; path=/`;
  }
});

afterEach(() => {
  clearSessionCookies();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("refreshAccessToken: Supabase Auth の 429", () => {
  it("429 では offline を返して cookie のセッションを残し、収まった後は更新できる", async () => {
    const { refreshAccessToken } = await import("./supabaseClient");

    const first = refreshAccessToken();
    await vi.advanceTimersByTimeAsync(31_000);
    expect(await first).toEqual({ kind: "offline" });
    expect(sessionCookieNames()).not.toEqual([]);

    // auth-js が失敗を保持する 60 秒を過ぎた後、429 が収まっている。
    rateLimitActive = false;
    await vi.advanceTimersByTimeAsync(61_000);
    const second = refreshAccessToken();
    await vi.advanceTimersByTimeAsync(0);
    expect(await second).toEqual({
      kind: "refreshed",
      token: rotated.access_token,
    });
  });
});
