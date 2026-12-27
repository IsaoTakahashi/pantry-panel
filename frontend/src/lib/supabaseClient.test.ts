import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// @supabase/ssr の createBrowserClient を mock
vi.mock("@supabase/ssr", () => ({
  createBrowserClient: vi.fn(() => ({ from: vi.fn() })), // 最小限の fake client
}));

describe("getSupabaseClient", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("env が設定されているとき non-null を返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    const { getSupabaseClient } = await import("./supabaseClient");
    expect(await getSupabaseClient()).not.toBeNull();
  });

  it("URL が未設定のとき null を返し warn を出す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { getSupabaseClient } = await import("./supabaseClient");
    expect(await getSupabaseClient()).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("ANON_KEY が未設定のとき null を返し warn を出す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const { getSupabaseClient } = await import("./supabaseClient");
    expect(await getSupabaseClient()).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });
});

// proposal の S-3（Issue #393）。createBrowserClient に渡された fetch が、
// Supabase Auth の 429 を 503 に読み替えることを確かめる。
describe("getSupabaseClient が渡す fetch", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("Supabase Auth の 429 を 503 に読み替える", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response("{}", { status: 429 })),
    );
    const { createBrowserClient } = await import("@supabase/ssr");
    const { getSupabaseClient } = await import("./supabaseClient");
    await getSupabaseClient();

    const options = vi.mocked(createBrowserClient).mock.calls.at(-1)?.[2];
    const passedFetch = options?.global?.fetch;
    if (!passedFetch) throw new Error("global.fetch が渡っていない");
    const res = await passedFetch(
      "https://example.supabase.co/auth/v1/token?grant_type=pkce",
    );

    expect(res.status).toBe(503);
  });
});

describe("peekSupabaseClient", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it("getSupabaseClient() が resolve するまでは undefined を返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    const { peekSupabaseClient } = await import("./supabaseClient");

    // モジュール評価直後、まだ誰も await していない時点では未解決。
    expect(peekSupabaseClient()).toBeUndefined();
  });

  it("getSupabaseClient() が resolve した後は同じクライアントを同期的に返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
    const { getSupabaseClient, peekSupabaseClient } = await import(
      "./supabaseClient"
    );

    const resolved = await getSupabaseClient();

    expect(peekSupabaseClient()).toBe(resolved);
  });

  it("env 未設定で無効なときは resolve 後に null を返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { getSupabaseClient, peekSupabaseClient } = await import(
      "./supabaseClient"
    );

    await getSupabaseClient();

    expect(peekSupabaseClient()).toBeNull();
  });
});

describe("refreshAccessToken", () => {
  beforeEach(() => {
    vi.resetModules();
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });

  async function loadWithRefresh(
    result: unknown,
    session: unknown = null,
    sessionError: unknown = null,
  ) {
    const { createBrowserClient } = await import("@supabase/ssr");
    vi.mocked(createBrowserClient).mockReturnValueOnce({
      auth: {
        refreshSession: vi.fn().mockResolvedValue(result),
        getSession: vi
          .fn()
          .mockResolvedValue({ data: { session }, error: sessionError }),
      },
    } as never);
    return import("./supabaseClient");
  }

  it("更新できたら新しいトークンを返す", async () => {
    const { refreshAccessToken } = await loadWithRefresh({
      data: { session: { access_token: "new-token" } },
      error: null,
    });
    expect(await refreshAccessToken()).toEqual({
      kind: "refreshed",
      token: "new-token",
    });
  });

  it("通信エラーなら圏外として返す", async () => {
    const { AuthRetryableFetchError } = await import("@supabase/supabase-js");
    const { refreshAccessToken } = await loadWithRefresh({
      data: { session: null },
      error: new AuthRetryableFetchError("Failed to fetch", 0),
    });
    expect(await refreshAccessToken()).toEqual({ kind: "offline" });
  });

  it("更新を拒否されたら拒否として返す", async () => {
    const { AuthApiError } = await import("@supabase/supabase-js");
    const { refreshAccessToken } = await loadWithRefresh({
      data: { session: null },
      error: new AuthApiError(
        "Invalid Refresh Token",
        400,
        "refresh_token_not_found",
      ),
    });
    expect(await refreshAccessToken()).toEqual({ kind: "denied" });
  });

  // 別タブなど別の actor が先にリフレッシュトークンを回転させたとき、
  // 更新は破棄される。セッションは有効なので、サインアウトさせず読み直す。
  it("更新が別の actor に破棄されたら、保存されたセッションを読み直して返す", async () => {
    const { AuthRefreshDiscardedError } = await import("@supabase/supabase-js");
    const { refreshAccessToken } = await loadWithRefresh(
      { data: { session: null }, error: new AuthRefreshDiscardedError() },
      { access_token: "rotated-token" },
    );
    expect(await refreshAccessToken()).toEqual({
      kind: "refreshed",
      token: "rotated-token",
    });
  });

  it("更新が破棄され、読み直してもセッションが無ければ拒否として返す", async () => {
    const { AuthRefreshDiscardedError } = await import("@supabase/supabase-js");
    const { refreshAccessToken } = await loadWithRefresh({
      data: { session: null },
      error: new AuthRefreshDiscardedError(),
    });
    expect(await refreshAccessToken()).toEqual({ kind: "denied" });
  });

  it("更新が破棄され、読み直しが通信エラーなら圏外として返す（拒否にしない）", async () => {
    const { AuthRefreshDiscardedError, AuthRetryableFetchError } = await import(
      "@supabase/supabase-js"
    );
    const { refreshAccessToken } = await loadWithRefresh(
      { data: { session: null }, error: new AuthRefreshDiscardedError() },
      null,
      new AuthRetryableFetchError("Failed to fetch", 0),
    );
    expect(await refreshAccessToken()).toEqual({ kind: "offline" });
  });

  it("クライアントが無効なら拒否として返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { refreshAccessToken } = await import("./supabaseClient");
    expect(await refreshAccessToken()).toEqual({ kind: "denied" });
  });
});
