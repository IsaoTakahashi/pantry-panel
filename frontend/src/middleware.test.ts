import type { CookieOptions } from "@supabase/ssr";
import {
  AuthApiError,
  AuthInvalidJwtError,
  AuthRefreshDiscardedError,
  AuthRetryableFetchError,
} from "@supabase/supabase-js";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// @supabase/ssr の createServerClient を mock し、middleware が
// getClaims() の結果 / エラーに応じてどう振る舞うかを確認する。
// 保護ルートは getClaims() で判定する。/stock-items は matcher から外れて
// いてこの関数に届かない（middleware.matcher.test.ts）。
// S-7（リフレッシュ成功時に Set-Cookie が付与される）/ S-8（リフレッシュ
// 失敗時も fail open で通過する）は下記の専用テストで検証する。
//
// createServerClient に渡される cookies オプション（getAll/setAll）も
// 捕捉する。S-7（リフレッシュ成功時に Set-Cookie が付与される）を検証
// するには、getClaimsMock の実装内から setAll を呼び出して
// 「@supabase/ssr がリフレッシュ中に内部で cookie を書き込む」挙動を再現する
// 必要がある（route.test.ts の capturedCookieMethods パターンを踏襲）。
//
// createServerClient だけを差し替え、他のエクスポート（combineChunks 等）は
// 実物を通す。テストで cookie を組み立てる buildSessionCookies
// （lib/sessionCookie.ts）はこれらの実物の関数に依存しているため、
// 全体を差し替えると壊れる。
type CapturedCookieMethods = {
  getAll: () => { name: string; value: string }[];
  setAll?: (
    cookiesToSet: { name: string; value: string; options: CookieOptions }[],
    headers: Record<string, string>,
  ) => void;
};

let capturedCookieMethods: CapturedCookieMethods | null = null;
const getClaimsMock = vi.fn();
vi.mock("@supabase/ssr", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...actual,
    createServerClient: (
      _url: string,
      _key: string,
      options: { cookies: CapturedCookieMethods },
    ) => {
      capturedCookieMethods = options.cookies;
      return {
        auth: { getClaims: getClaimsMock },
      };
    },
  };
});

function makeRequest(
  path: string,
  cookies?: { name: string; value: string }[],
): NextRequest {
  const init = cookies?.length
    ? {
        headers: {
          cookie: cookies.map((c) => `${c.name}=${c.value}`).join("; "),
        },
      }
    : undefined;
  return new NextRequest(new URL(path, "https://example.com"), init);
}

describe("middleware", () => {
  beforeEach(() => {
    vi.resetModules();
    getClaimsMock.mockReset();
    capturedCookieMethods = null;
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "anon-key";
  });

  it("保護ルート・セッション無しのとき /login へリダイレクトする（正常系なのでログしない）", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getClaimsMock.mockResolvedValue({ data: null, error: null });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://example.com/login");
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("保護ルート・有効なセッションありのとき通過させる（正常系なのでログしない）", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getClaimsMock.mockResolvedValue({
      data: { claims: { sub: "user-1" } },
      error: null,
    });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("S-7: セッションリフレッシュ成功時、更新後の cookie が Set-Cookie として付与される", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    getClaimsMock.mockImplementation(async () => {
      // @supabase/ssr が getClaims() 内部でリフレッシュを検知し、新しい
      // アクセストークンを cookie に書き込む挙動を再現する。
      capturedCookieMethods?.setAll?.(
        [
          {
            name: "sb-access-token",
            value: "refreshed-token-value",
            options: { path: "/" },
          },
        ],
        {
          "Cache-Control":
            "private, no-cache, no-store, must-revalidate, max-age=0",
        },
      );
      return { data: { claims: { sub: "user-1" } }, error: null };
    });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(res.cookies.get("sb-access-token")?.value).toBe(
      "refreshed-token-value",
    );
    expect(res.headers.get("Cache-Control")).toContain("no-store");
    // 更新後の cookie は、後続の Server Component（layout.tsx の cookies()）
    // へ転送されるリクエストにも載る（NextResponse.next({ request }) による
    // 転送。x-pp-authenticated を廃止した今も、layout が更新後のトークンを
    // 読めることの前提になる。sliding-refresh-skip-middleware design.md D3）。
    expect(res.headers.get("x-middleware-override-headers")).toContain(
      "cookie",
    );
    expect(res.headers.get("x-middleware-request-cookie")).toContain(
      "sb-access-token=refreshed-token-value",
    );
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it("リフレッシュが例外を投げても fail open で通過させる（保護ルートでもリダイレクトしない）。console.error でログされる", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const thrown = new Error("network error");
    getClaimsMock.mockRejectedValue(thrown);
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    // fail open は黙って行わず、observability のため必ずログを残す
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("threw"),
      thrown,
    );
    errorSpy.mockRestore();
  });

  // getClaims() は一時的な障害（AuthRetryableFetchError 等）でも reject せず、
  // `{ data: null, error }` を resolve で返す（auth-js の実装を確認済み）。
  // data === null だけを見て redirect すると、この resolve パスが未ログイン
  // 確定と誤判定され fail open が壊れる。これが実際の discriminator。
  //
  // モックは実際の AuthRetryableFetchError インスタンスを使う必要がある。
  // isAuthRetryableFetchError() は isAuthError()（`__isAuthError` プロパティの
  // ダックタイピング。AuthError のコンストラクタが実際に設定する）を経由する
  // ため、`{ name: "AuthRetryableFetchError" }` のようなプレーンオブジェクトは
  // 型ガードを満たさず、このテストは（変更後の実装に対して）誤って
  // 「定義不能 → fail open しない」分岐を通ってしまう。
  it("getClaims が AuthRetryableFetchError 付きで resolve しても fail open で通過させる。console.error でログされる", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const claimsError = new AuthRetryableFetchError("fetch failed", 0);
    getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    // fail open は黙って行わず、observability のため必ずログを残す
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("resolved with an error"),
      claimsError,
    );
    errorSpy.mockRestore();
  });

  // S-2: AuthRefreshDiscardedError は「サーバーはリフレッシュに成功したが、
  // ローカルのセッション状態が途中で変わった（例: 別タブでの同時 signOut）
  // ため保存を見送った」ことを示す benign な競合状態であり、トークン自体が
  // 無効なわけではない。fail open 側に分類され、redirect しない。
  it("getClaims が AuthRefreshDiscardedError 付きで resolve しても fail open で通過させる", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const claimsError = new AuthRefreshDiscardedError();
    getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    // fail open は黙って行わず、observability のため必ずログを残す
    expect(errorSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining("resolved with an error"),
      claimsError,
    );
    errorSpy.mockRestore();
  });

  // S-3: いずれの型ガード（Retryable / RefreshDiscarded）も満たさない resolve
  // エラー（例: AuthInvalidJwtError）は、本 change の核となる discriminator。
  // 旧実装（error !== null なら常に fail open）ではこのケースも通過して
  // しまっていたが、新実装では「判定不能」ではなく「未ログイン確定」として
  // 扱われ、保護ルートでは /login へ redirect する。
  it("S-3: getClaims が AuthInvalidJwtError 付きで resolve した場合、保護ルートでは /login へリダイレクトする", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const claimsError = new AuthInvalidJwtError("Token signature is invalid");
    getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/invite"));

    expect(res.status).toBe(307);
    expect(res.headers.get("location")).toBe("https://example.com/login");
    errorSpy.mockRestore();
  });

  // S-3 非保護ルート版（回帰チェック）: isDefinitelyUnauthenticated が true に
  // なっても、matchesPath(..., PROTECTED_PATHS) が false なら redirect しない
  // という既存の AND ゲートは本 change で変更していない。
  it("S-3非保護ルート: getClaims が AuthInvalidJwtError 付きで resolve しても非保護ルートではリダイレクトしない", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const claimsError = new AuthInvalidJwtError("Token signature is invalid");
    getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/health"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    errorSpy.mockRestore();
  });

  it("/login は除外ルートなので getClaims を呼ばず通過させる", async () => {
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/login"));

    expect(res.status).toBe(200);
    expect(getClaimsMock).not.toHaveBeenCalled();
  });

  it("/auth/clear-session は除外ルートなので getClaims を呼ばず通過させる", async () => {
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/auth/clear-session"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
    expect(getClaimsMock).not.toHaveBeenCalled();
  });

  it("非保護ルート・セッション無しでもリダイレクトしない", async () => {
    getClaimsMock.mockResolvedValue({ data: null, error: null });
    const { middleware } = await import("./middleware");

    const res = await middleware(makeRequest("/health"));

    expect(res.status).toBe(200);
    expect(res.headers.get("location")).toBeNull();
  });

  // S-9 (Issue #260): isDefinitelyUnauthenticated になる2経路
  // (a) data===null && error===null と (b) AuthInvalidJwtError resolve の
  // どちらでも、redirectResponse は request が持っていた sb-*-auth-token
  // cookie（チャンク分割されたものを含む）を失効させなければならない。
  // ブラウザ側の createBrowserClient（supabaseClient.ts）は同じ cookie
  // ストアを読むため、cookie が残ると /login → /stock-items の
  // リダイレクトループになる（Issue #260）。
  //
  // 事前検証（実装前の RED 確認）: この単体テストは createServerClient
  // 自体を丸ごとモックしているため、@supabase/ssr が実環境の (a) で内部の
  // setAll() を呼んで cookie を消しているかどうかはこのテストからは
  // 観測できない（テストの getClaimsMock は setAll を呼ばない）。その結果、
  // 修正前の実装では (a)(b) の両方が red になった。つまり
  // middleware.ts 自身は経路によらず cookie を明示的にクリアしていない
  // ため、修正は経路を問わず isDefinitelyUnauthenticated の redirect
  // 分岐全体に対して行う。
  describe("S-9: redirect 時に sb-*-auth-token cookie を失効させる", () => {
    it("(a) セッション無し(data/error 共に null) で redirect する際、単一の auth-token cookie を失効させる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      getClaimsMock.mockResolvedValue({ data: null, error: null });
      const { middleware } = await import("./middleware");

      const res = await middleware(
        makeRequest("/invite", [
          { name: "sb-fakeref-auth-token", value: "stale-value" },
        ]),
      );

      expect(res.status).toBe(307);
      const cleared = res.cookies.get("sb-fakeref-auth-token");
      expect(cleared?.value).toBe("");
      errorSpy.mockRestore();
    });

    it("(a) セッション無しで redirect する際、チャンク分割された auth-token cookie を両方失効させる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      getClaimsMock.mockResolvedValue({ data: null, error: null });
      const { middleware } = await import("./middleware");

      const res = await middleware(
        makeRequest("/invite", [
          { name: "sb-fakeref-auth-token.0", value: "chunk0" },
          { name: "sb-fakeref-auth-token.1", value: "chunk1" },
        ]),
      );

      expect(res.status).toBe(307);
      expect(res.cookies.get("sb-fakeref-auth-token.0")?.value).toBe("");
      expect(res.cookies.get("sb-fakeref-auth-token.1")?.value).toBe("");
      errorSpy.mockRestore();
    });

    it("(b) AuthInvalidJwtError resolve で redirect する際、単一の auth-token cookie を失効させる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const claimsError = new AuthInvalidJwtError("Token signature is invalid");
      getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
      const { middleware } = await import("./middleware");

      const res = await middleware(
        makeRequest("/invite", [
          { name: "sb-fakeref-auth-token", value: "stale-value" },
        ]),
      );

      expect(res.status).toBe(307);
      const cleared = res.cookies.get("sb-fakeref-auth-token");
      expect(cleared?.value).toBe("");
      errorSpy.mockRestore();
    });

    it("(b) AuthInvalidJwtError resolve で redirect する際、チャンク分割された auth-token cookie を両方失効させる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const claimsError = new AuthInvalidJwtError("Token signature is invalid");
      getClaimsMock.mockResolvedValue({ data: null, error: claimsError });
      const { middleware } = await import("./middleware");

      const res = await middleware(
        makeRequest("/invite", [
          { name: "sb-fakeref-auth-token.0", value: "chunk0" },
          { name: "sb-fakeref-auth-token.1", value: "chunk1" },
        ]),
      );

      expect(res.status).toBe(307);
      expect(res.cookies.get("sb-fakeref-auth-token.0")?.value).toBe("");
      expect(res.cookies.get("sb-fakeref-auth-token.1")?.value).toBe("");
      errorSpy.mockRestore();
    });
  });

  // Phase 0 (stock-items-ttfb-reduction tasks.md 1.1): cold時のTTFB内訳を
  // 本番のServer-Timingデータから判断できるようにするため、getClaims()の
  // 実行時間を計測しレスポンスヘッダーに載せる。挙動（redirect判定・
  // fail-open/closed）自体は変更しない。
  describe("Server-Timing: getClaims() の実行時間を計測する", () => {
    it("認証済みで通過するとき、Server-Timing ヘッダーに claims の所要時間が含まれる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      getClaimsMock.mockResolvedValue({
        data: { claims: { sub: "user-1" } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      const res = await middleware(makeRequest("/invite"));

      expect(res.status).toBe(200);
      expect(res.headers.get("Server-Timing")).toMatch(
        /claims;dur=\d+(\.\d+)?/,
      );
      errorSpy.mockRestore();
    });

    it("未ログイン確定で /login へリダイレクトするときも、Server-Timing ヘッダーに claims の所要時間が含まれる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      getClaimsMock.mockResolvedValue({ data: null, error: null });
      const { middleware } = await import("./middleware");

      const res = await middleware(makeRequest("/invite"));

      expect(res.status).toBe(307);
      expect(res.headers.get("Server-Timing")).toMatch(
        /claims;dur=\d+(\.\d+)?/,
      );
      errorSpy.mockRestore();
    });

    it("getClaims が例外を投げて fail open するときも、Server-Timing ヘッダーに claims の所要時間が含まれる", async () => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      getClaimsMock.mockRejectedValue(new Error("network error"));
      const { middleware } = await import("./middleware");

      const res = await middleware(makeRequest("/invite"));

      expect(res.status).toBe(200);
      expect(res.headers.get("Server-Timing")).toMatch(
        /claims;dur=\d+(\.\d+)?/,
      );
      errorSpy.mockRestore();
    });
  });
  // sliding-refresh-skip-middleware: /stock-items は matcher から外れて
  // middleware を通らない（middleware.matcher.test.ts）。そのうえで、ほかの
  // 保護ルートは従来どおり getClaims() で判定する。/stock-items/<子パス> は
  // matcher の対象のままなので、同じく getClaims() で判定される。
  describe("S-9: 保護ルートは getClaims() で判定する", () => {
    it.each(["/", "/invite", "/no-group"])(
      "%s では getClaims で判定する",
      async (path) => {
        getClaimsMock.mockResolvedValue({
          data: { claims: { sub: "user-1" } },
          error: null,
        });
        const { middleware } = await import("./middleware");

        const res = await middleware(makeRequest(path));

        expect(res.status).toBe(200);
        expect(getClaimsMock).toHaveBeenCalledTimes(1);
      },
    );

    it("/stock-items/<子パス> は /stock-items と同一ではないので getClaims で判定する", async () => {
      getClaimsMock.mockResolvedValue({
        data: { claims: { sub: "user-1" } },
        error: null,
      });
      const { middleware } = await import("./middleware");

      await middleware(makeRequest("/stock-items/abc"));

      expect(getClaimsMock).toHaveBeenCalledTimes(1);
    });
  });
});
