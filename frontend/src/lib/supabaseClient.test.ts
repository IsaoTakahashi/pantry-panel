import { beforeEach, describe, expect, it, vi } from "vitest";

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

  async function loadWithRefresh(result: unknown) {
    const { createBrowserClient } = await import("@supabase/ssr");
    vi.mocked(createBrowserClient).mockReturnValueOnce({
      auth: { refreshSession: vi.fn().mockResolvedValue(result) },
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

  it("クライアントが無効なら拒否として返す", async () => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = "";
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { refreshAccessToken } = await import("./supabaseClient");
    expect(await refreshAccessToken()).toEqual({ kind: "denied" });
  });
});
