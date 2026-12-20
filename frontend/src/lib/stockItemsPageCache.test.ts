import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createFakeCacheStorageWithSavedStockItems,
  FakeCacheStorage,
} from "@/test-utils/fakeCacheStorage";
import {
  clearStockItemsPageCache,
  isAuthRedirectHtml,
  isCacheableStockItemsHtml,
  STOCK_ITEMS_PAGE_CACHE,
  stockItemsPageCachePlugin,
} from "./stockItemsPageCache";

// Fixtures modelled on what this app actually emits for /stock-items:
// - a normal render with stock items carries the snapshot marker on an element
// - SSR without initialItems (token unreadable etc.) renders no marker
// - getInitialStockItems() calls redirect("/auth/clear-session"), which in
//   production comes back as HTTP 200 with NEXT_REDIRECT in the body
// - without a session cookie, the next.config redirect rule sends /stock-items
//   to /login with a real 307, which a navigation fetch in the SW sees as an
//   opaqueredirect (status 0)
// - with an expired access token, SSR skips the API and renders without
//   initial items (the no-marker fixture), not a redirect
const STOCK_HTML = `<!DOCTYPE html><html><body><div class="min-h-screen" data-stock-snapshot-at="1766200000000"><header>Pantry Panel</header><article>醤油</article></div><script>self.__next_f.push([1,"..."])</script></body></html>`;
const NO_INITIAL_ITEMS_HTML = `<!DOCTYPE html><html><body><div class="min-h-screen"><header>Pantry Panel</header><p>Loading...</p></div></body></html>`;
const redirectHtml = (to: string) =>
  `<!DOCTYPE html><html><head><meta id="__next-page-redirect" http-equiv="refresh" content="1;url=${to}"/></head><body><script>self.__next_f.push([1,"0:{\\"digest\\":\\"NEXT_REDIRECT;replace;${to};307;\\"}"])</script></body></html>`;
const ERROR_HTML = `<!DOCTYPE html><html><body><h2>Application error: a server-side exception has occurred</h2></body></html>`;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("STOCK_ITEMS_PAGE_CACHE", () => {
  it("保存先のキャッシュ名は既存のドキュメント用キャッシュと分ける", () => {
    expect(STOCK_ITEMS_PAGE_CACHE).toBe("pantry-stock-items-page");
  });
});

describe("isCacheableStockItemsHtml: 在庫が入った正常な一覧だけを保存してよいと判定する", () => {
  it("在庫一覧が描画された HTML（目印あり）は保存してよい", () => {
    expect(isCacheableStockItemsHtml(STOCK_HTML)).toBe(true);
  });

  it("初期在庫なしで描画された HTML（目印なし）は保存しない", () => {
    expect(isCacheableStockItemsHtml(NO_INITIAL_ITEMS_HTML)).toBe(false);
  });

  it("セッション破棄への転送（200 + NEXT_REDIRECT）は保存しない", () => {
    expect(isCacheableStockItemsHtml(redirectHtml("/auth/clear-session"))).toBe(
      false,
    );
  });

  it("エラー画面の HTML は保存しない", () => {
    expect(isCacheableStockItemsHtml(ERROR_HTML)).toBe(false);
  });

  it("目印の属性名だけがあって描画時刻の値がない HTML は保存しない", () => {
    expect(
      isCacheableStockItemsHtml("<div data-stock-snapshot-at></div>"),
    ).toBe(false);
  });
});

describe("isAuthRedirectHtml: 認証・所属の拒否による転送かを判定する", () => {
  it.each([["/auth/clear-session"], ["/login"], ["/no-group"]])(
    "%s への NEXT_REDIRECT は拒否として扱う",
    (to) => {
      expect(isAuthRedirectHtml(redirectHtml(to))).toBe(true);
    },
  );

  it("在庫一覧の HTML は拒否ではない", () => {
    expect(isAuthRedirectHtml(STOCK_HTML)).toBe(false);
  });

  it("エラー画面の HTML は拒否ではない（圏外・障害と区別する）", () => {
    expect(isAuthRedirectHtml(ERROR_HTML)).toBe(false);
  });

  it("ログインと無関係な行き先への転送は拒否ではない", () => {
    expect(isAuthRedirectHtml(redirectHtml("/stock-items"))).toBe(false);
  });
});

describe("clearStockItemsPageCache: 保存した在庫一覧を消す", () => {
  it("保存した /stock-items を消し、他のキャッシュは残す", async () => {
    const storage = await createFakeCacheStorageWithSavedStockItems();
    vi.stubGlobal("caches", storage);

    await clearStockItemsPageCache();

    expect(storage.hasEntry(STOCK_ITEMS_PAGE_CACHE, "/stock-items")).toBe(
      false,
    );
    expect(storage.hasEntry("pantry-static-assets", "/icon-192.png")).toBe(
      true,
    );
  });

  it("CacheStorage がない環境（非 HTTPS・SSR など）では何もせずに終わる", async () => {
    vi.stubGlobal("caches", undefined);
    await expect(clearStockItemsPageCache()).resolves.toBeUndefined();
  });
});

type CacheWillUpdate = NonNullable<
  typeof stockItemsPageCachePlugin.cacheWillUpdate
>;
type CacheWillUpdateParam = Parameters<CacheWillUpdate>[0];
type CacheKeyWillBeUsed = NonNullable<
  typeof stockItemsPageCachePlugin.cacheKeyWillBeUsed
>;
type CacheKeyWillBeUsedParam = Parameters<CacheKeyWillBeUsed>[0];

const STOCK_ITEMS_URL = "http://localhost/stock-items";

function htmlResponse(body: string, status = 200): Response {
  return new Response(body, {
    status,
    headers: { "content-type": "text/html; charset=utf-8" },
  });
}

// Response cannot be constructed with status 0, so model what a navigation
// fetch with redirect: "manual" hands the SW for the cookie-less 307 to /login.
function opaqueRedirectResponse(): Response {
  const fake = {
    type: "opaqueredirect",
    status: 0,
    ok: false,
    redirected: false,
    headers: new Headers(),
    body: null,
    bodyUsed: false,
    text: async () => "",
    clone: () => fake,
  };
  return fake as unknown as Response;
}

async function runCacheWillUpdate(response: Response) {
  const cacheWillUpdate = stockItemsPageCachePlugin.cacheWillUpdate;
  if (!cacheWillUpdate) throw new Error("cacheWillUpdate is not defined");
  return cacheWillUpdate({
    request: new Request(STOCK_ITEMS_URL),
    response,
    state: { startedAt: Date.now() },
  } as unknown as CacheWillUpdateParam);
}

describe("stockItemsPageCachePlugin.cacheWillUpdate: 裏で取り直した応答を保存するか決める", () => {
  it("在庫一覧が描画された 200 の応答は保存され、保存される本文は読み取れる", async () => {
    vi.stubGlobal("caches", new FakeCacheStorage());
    const result = await runCacheWillUpdate(htmlResponse(STOCK_HTML));

    expect(result).toBeTruthy();
    // 判定のために本文を読んでも、保存する応答の本文は消費されていない
    await expect((result as Response).text()).resolves.toContain(
      'data-stock-snapshot-at="1766200000000"',
    );
  });

  it("初期在庫なしの描画は保存せず、既存の保存も残す", async () => {
    const storage = await createFakeCacheStorageWithSavedStockItems();
    vi.stubGlobal("caches", storage);

    const result = await runCacheWillUpdate(
      htmlResponse(NO_INITIAL_ITEMS_HTML),
    );

    expect(result ?? null).toBeNull();
    expect(storage.hasEntry(STOCK_ITEMS_PAGE_CACHE, "/stock-items")).toBe(true);
  });

  it("エラー（5xx）は目印があっても保存せず、既存の保存も残す", async () => {
    const storage = await createFakeCacheStorageWithSavedStockItems();
    vi.stubGlobal("caches", storage);

    const result = await runCacheWillUpdate(htmlResponse(STOCK_HTML, 500));

    expect(result ?? null).toBeNull();
    expect(storage.hasEntry(STOCK_ITEMS_PAGE_CACHE, "/stock-items")).toBe(true);
  });

  it("セッション破棄への転送（200 + NEXT_REDIRECT）は保存せず、保存済みの一覧を消す", async () => {
    const storage = await createFakeCacheStorageWithSavedStockItems();
    vi.stubGlobal("caches", storage);

    const result = await runCacheWillUpdate(
      htmlResponse(redirectHtml("/auth/clear-session")),
    );

    expect(result ?? null).toBeNull();
    expect(storage.hasEntry(STOCK_ITEMS_PAGE_CACHE, "/stock-items")).toBe(
      false,
    );
  });

  it("未ログインでログイン画面へ転送された応答（opaqueredirect, status 0）は保存せず、保存済みの一覧を消す", async () => {
    const storage = await createFakeCacheStorageWithSavedStockItems();
    vi.stubGlobal("caches", storage);

    const result = await runCacheWillUpdate(opaqueRedirectResponse());

    expect(result ?? null).toBeNull();
    expect(storage.hasEntry(STOCK_ITEMS_PAGE_CACHE, "/stock-items")).toBe(
      false,
    );
  });
});

describe("stockItemsPageCachePlugin.cacheKeyWillBeUsed: 保存は常に 1 件", () => {
  it("検索文字列付きで開いても /stock-items のキーで保存・参照する", async () => {
    const cacheKeyWillBeUsed = stockItemsPageCachePlugin.cacheKeyWillBeUsed;
    if (!cacheKeyWillBeUsed)
      throw new Error("cacheKeyWillBeUsed is not defined");

    for (const mode of ["read", "write"] as const) {
      const key = await cacheKeyWillBeUsed({
        request: new Request(`${STOCK_ITEMS_URL}?utm_source=homescreen`),
        mode,
      } as unknown as CacheKeyWillBeUsedParam);
      const url = new URL(typeof key === "string" ? key : key.url);
      expect(url.pathname).toBe("/stock-items");
      expect(url.search).toBe("");
    }
  });
});
