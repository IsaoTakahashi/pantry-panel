import { AuthClient, isAuthRetryableFetchError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createSupabaseFetch,
  resetRefreshCooldownForTest,
} from "./supabaseFetch";

// 実際の auth-js に 429 を返す fetch を渡して、ラッパーの有無でセッションが
// 残るか消えるかを確かめる（Issue #393、proposal の S-2）。auth-js を上げて
// 429・503 の扱いが変わったら落ちて気づけるようにするテスト。
//
// auth-js は更新が一時障害で失敗すると、30 秒に収まるまで 200・400・800 ms…
// の間隔で再試行し、その条件で Date.now() を読む。偽の時計（Date を含む）で
// 進める。

const SUPABASE_URL = "https://example.supabase.co";
const STORAGE_KEY = "sb-example-auth-token";

function base64url(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function expiredSession() {
  const exp = Math.floor(Date.now() / 1000) - 60;
  const accessToken = [
    base64url({ alg: "ES256", typ: "JWT", kid: "test-kid" }),
    base64url({ sub: "user-1", exp, role: "authenticated" }),
    "signature",
  ].join(".");
  return {
    access_token: accessToken,
    refresh_token: "valid-refresh-token",
    token_type: "bearer",
    expires_in: 3600,
    expires_at: exp,
    user: { id: "user-1", aud: "authenticated", app_metadata: {} },
  };
}

function memoryStorage() {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      items.set(key, value);
    },
    removeItem: (key: string) => {
      items.delete(key);
    },
  };
}

let tokenRequests: number;

beforeEach(() => {
  vi.useFakeTimers();
  resetRefreshCooldownForTest();
  tokenRequests = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url.includes("/auth/v1/token")) tokenRequests += 1;
      return new Response(
        JSON.stringify({
          code: "over_request_rate_limit",
          message: "Request rate limit reached",
        }),
        { status: 429, headers: { "content-type": "application/json" } },
      );
    }),
  );
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function refreshWith(fetchImpl: typeof fetch) {
  const storage = memoryStorage();
  storage.setItem(STORAGE_KEY, JSON.stringify(expiredSession()));
  const client = new AuthClient({
    url: `${SUPABASE_URL}/auth/v1`,
    storageKey: STORAGE_KEY,
    storage,
    persistSession: true,
    autoRefreshToken: false,
    detectSessionInUrl: false,
    fetch: fetchImpl,
  });
  const pending = client.refreshSession();
  await vi.advanceTimersByTimeAsync(31_000);
  const { error } = await pending;
  return { error, storage };
}

describe("実際の auth-js での Supabase Auth の 429", () => {
  it("ラッパーを通すと一時障害になり、セッションが残り、/token の要求は 1 回だけ", async () => {
    const { error, storage } = await refreshWith(
      createSupabaseFetch(SUPABASE_URL),
    );

    expect(isAuthRetryableFetchError(error)).toBe(true);
    expect(storage.items.has(STORAGE_KEY)).toBe(true);
    expect(tokenRequests).toBe(1);
  });

  it("ラッパーを通さないと status 429 の拒否になり、セッションが消える（auth-js の素の挙動）", async () => {
    const { error, storage } = await refreshWith((input, init) =>
      globalThis.fetch(input, init),
    );

    expect(isAuthRetryableFetchError(error)).toBe(false);
    expect(error).toMatchObject({ name: "AuthApiError", status: 429 });
    expect(storage.items.has(STORAGE_KEY)).toBe(false);
  });
});
