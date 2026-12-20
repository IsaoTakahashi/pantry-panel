import { expect, test } from "@playwright/test";

/**
 * Service Worker E2E (project: "sw").
 *
 * Runs against a real production build served on port 3001
 * (see `playwright.config.ts`).
 *
 * Covers spec scenarios:
 *   - S-1: 本番ビルドで /sw.js が配信される
 *   - S-2: 本番ビルドでブラウザが SW を登録しスコープが / になる
 *   - S-5: install 後に CacheStorage が pre-cache 対象で満たされる
 *   - S-6: /api/* レスポンスはキャッシュされない（NetworkOnly）
 *   - S-7: 静的アセットはキャッシュから即返る（CacheFirst）
 *   - S-8: shell HTML はオンライン時に最新を取得しキャッシュを更新する（NetworkFirst） — see note
 *
 * S-9 / S-10 (skipWaiting + clientsClaim) are covered by source-inspection
 * unit tests in src/sw.config.test.ts; observing actual SW-generation
 * switchovers in E2E is high-cost and low-value.
 */

test.describe("Service Worker", () => {
  test("S-1: 本番ビルドで /sw.js が 200 で配信される", async ({ request }) => {
    const response = await request.get("/sw.js");
    expect(response.status()).toBe(200);
    const body = await response.text();
    expect(body.length).toBeGreaterThan(100);
    // Must look like a service worker script (Serwist output contains "precache"
    // and references to the standard self/registration globals).
    expect(body).toMatch(/precache/);
  });

  test("S-2: ブラウザが SW を登録しスコープが / になる", async ({ page }) => {
    await page.goto("/health");
    const scope = await page.evaluate(async () => {
      const reg = await navigator.serviceWorker.ready;
      return reg.scope;
    });
    expect(scope).toMatch(/\/$/);
  });

  test("S-5: install 後に CacheStorage が pre-cache 対象を含む", async ({
    page,
  }) => {
    await page.goto("/health");
    // Wait for the SW to be active. ready resolves when there's an active worker.
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Poll briefly for the precache cache to populate (install runs async).
    const cachedUrls = await page.evaluate(async () => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const cacheNames = await caches.keys();
        const collected: string[] = [];
        for (const name of cacheNames) {
          const cache = await caches.open(name);
          const requests = await cache.keys();
          for (const req of requests) {
            collected.push(new URL(req.url).pathname);
          }
        }
        if (collected.length > 0) {
          return collected;
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      return [];
    });

    expect(cachedUrls.length).toBeGreaterThan(0);
    // At least one of the icons must be precached.
    expect(cachedUrls.some((p) => p === "/icon-192.png")).toBe(true);
    // And at least one chunk under /_next/static/
    expect(cachedUrls.some((p) => p.startsWith("/_next/static/"))).toBe(true);
  });

  test("S-6: /api/* のレスポンスは CacheStorage に保存されない", async ({
    page,
  }) => {
    await page.goto("/health");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Trigger the API call from inside the page so the SW intercepts it.
    await page.evaluate(async () => {
      try {
        await fetch("/api/health");
      } catch {
        // ignored — even a network error must not be cached
      }
    });

    const cachedApi = await page.evaluate(async () => {
      const match = await caches.match("/api/health");
      return match ? await match.text() : null;
    });
    expect(cachedApi).toBeNull();
  });

  test("S-8: shell HTML は NetworkFirst (オンライン時に最新取得 + キャッシュ更新) で配信される", async ({
    page,
  }) => {
    // Plant a known stale body into the document cache, then navigate online.
    // NetworkFirst must (a) ignore the planted stale body and render the real
    // network /health, and (b) overwrite the cache with that network response.
    // page.route is not usable here because Playwright does not intercept
    // SW-initiated fetches in this configuration — direct cache manipulation
    // discriminates NetworkFirst vs the alternatives cleanly:
    //   - CacheFirst: renders the planted v1 — never hits the network.
    //   - StaleWhileRevalidate: renders the planted v1 instantly (then updates).
    //   - NetworkFirst (this): renders the real /health (no #m marker) and
    //     overwrites the cache with the network body (no V1_MARKER).
    const V1_MARKER = "stale-marker-v1";
    const DOC_CACHE = "pantry-document-pages"; // must match sw.ts cacheName.

    // 1) Register & wait for the SW to control the page.
    await page.goto("/health");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
      while (!navigator.serviceWorker.controller) {
        await new Promise((r) => setTimeout(r, 50));
      }
    });

    // 2) Plant a synthetic stale response into the document cache for /health.
    //    The cache key must be the full URL string (Serwist's default), not
    //    just the path.
    await page.evaluate(
      async ([cacheName, marker]) => {
        const cache = await caches.open(cacheName);
        const url = new URL("/health", location.origin).toString();
        await cache.put(
          new Request(url),
          new Response(
            `<!doctype html><html><body><main id="m">${marker}</main></body></html>`,
            { headers: { "content-type": "text/html; charset=utf-8" } },
          ),
        );
      },
      [DOC_CACHE, V1_MARKER] as const,
    );

    // 3) Network leg: navigation must render the real /health from the
    //    network, NOT the planted stale body. The real page has no #m marker.
    await page.goto("/health");
    await expect(page.locator("#m")).toHaveCount(0);

    // 4) Cache-update leg: NetworkFirst must overwrite the cache with the
    //    real /health response (which does NOT contain V1_MARKER).
    const cachedAfter = await page.evaluate(
      async ([cacheName, marker]) => {
        const url = new URL("/health", location.origin).toString();
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const cache = await caches.open(cacheName);
          const match = await cache.match(url);
          if (match) {
            const text = await match.text();
            if (!text.includes(marker)) return text;
          }
          await new Promise((r) => setTimeout(r, 100));
        }
        const cache = await caches.open(cacheName);
        const fallback = await cache.match(url);
        return fallback ? await fallback.text() : null;
      },
      [DOC_CACHE, V1_MARKER] as const,
    );
    expect(cachedAfter).not.toBeNull();
    expect(cachedAfter).not.toContain(V1_MARKER);
    expect((cachedAfter ?? "").length).toBeGreaterThan(0);
  });

  test("S-7: 静的アセット (_next/static/*) は CacheFirst でネットワーク非依存", async ({
    page,
  }) => {
    await page.goto("/health");
    await page.evaluate(async () => {
      await navigator.serviceWorker.ready;
    });

    // Find a representative cached _next/static asset.
    const targetPath = await page.evaluate(async () => {
      const deadline = Date.now() + 10_000;
      while (Date.now() < deadline) {
        const cacheNames = await caches.keys();
        for (const name of cacheNames) {
          const cache = await caches.open(name);
          const requests = await cache.keys();
          for (const req of requests) {
            const url = new URL(req.url);
            if (url.pathname.startsWith("/_next/static/")) {
              return url.pathname;
            }
          }
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      return null;
    });
    expect(targetPath).not.toBeNull();
    if (!targetPath) return;

    // Replace the network with a failing handler. CacheFirst should still
    // serve the cached body successfully.
    await page.route(targetPath, async (route) => {
      await route.fulfill({ status: 503, body: "network-blocked" });
    });

    const status = await page.evaluate(async (path) => {
      const res = await fetch(path);
      return res.status;
    }, targetPath);
    expect(status).toBe(200);
  });

  // Issue #360: /stock-items の HTML は StaleWhileRevalidate。sw project は認証
  // を持たないので、保存済みの一覧を CacheStorage に直接置いて確かめる（S-8 と
  // 同じ手法）。未ログイン（セッション cookie なし）の裏の取り直しは next.config の
  // redirects による 307 → /login になり（#362 で middleware から移った）、
  // SW には opaqueredirect として届く。これは「拒否」なので保存済みの一覧は
  // 上書きされずに消える。認証付きで在庫が保存される経路は単体テスト
  // （src/lib/stockItemsPageCache.test.ts）、tasks 7.2 の手動確認、8.1 の本番計測で見る。
  test.describe("Issue #360: /stock-items stale-while-revalidate", () => {
    const PAGE_CACHE = "pantry-stock-items-page"; // must match sw.ts
    const PLANTED_MARKER = "planted-stock-items-v1";

    async function waitForController(page: import("@playwright/test").Page) {
      await page.goto("/health");
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
        while (!navigator.serviceWorker.controller) {
          await new Promise((r) => setTimeout(r, 50));
        }
      });
    }

    async function plantStockItems(page: import("@playwright/test").Page) {
      await page.evaluate(
        async ([cacheName, marker]) => {
          const cache = await caches.open(cacheName);
          const url = new URL("/stock-items", location.origin).toString();
          await cache.put(
            new Request(url),
            new Response(
              `<!doctype html><html><body><main id="planted" data-stock-snapshot-at="1">${marker}</main></body></html>`,
              { headers: { "content-type": "text/html; charset=utf-8" } },
            ),
          );
        },
        [PAGE_CACHE, PLANTED_MARKER] as const,
      );
    }

    // 裏の取り直し（307 → opaqueredirect → 消去）の完了を待つ。消えなければ
    // 残っている本文を返す。
    async function waitForSavedPageCleared(
      page: import("@playwright/test").Page,
    ): Promise<string | null> {
      return page.evaluate(async (cacheName) => {
        const url = new URL("/stock-items", location.origin).toString();
        const deadline = Date.now() + 10_000;
        while (Date.now() < deadline) {
          const cache = await caches.open(cacheName);
          const match = await cache.match(url);
          if (!match) return null;
          await new Promise((r) => setTimeout(r, 100));
        }
        const cache = await caches.open(cacheName);
        const match = await cache.match(url);
        return match ? await match.text() : null;
      }, PAGE_CACHE);
    }

    test("保存済みの /stock-items はネットワークを待たずに保存済みの HTML で表示される", async ({
      page,
    }) => {
      await waitForController(page);
      await plantStockItems(page);

      await page.goto("/stock-items");

      // NetworkFirst なら 307 の転送で /login に着き、#planted は出ない
      await expect(page.locator("#planted")).toHaveText(PLANTED_MARKER);
      expect(new URL(page.url()).pathname).toBe("/stock-items");
    });

    test("裏の取り直しがログイン画面への転送なら、保存済みの一覧は上書きされずに消える", async ({
      page,
    }) => {
      await waitForController(page);
      await plantStockItems(page);

      await page.goto("/stock-items");
      await expect(page.locator("#planted")).toBeVisible();

      const remaining = await waitForSavedPageCleared(page);
      expect(remaining).toBeNull();
    });

    test("オフラインでも保存済みの /stock-items が表示される", async ({
      page,
      context,
    }) => {
      await waitForController(page);
      await plantStockItems(page);
      await page.goto("/stock-items");
      await expect(page.locator("#planted")).toBeVisible();
      // 裏の取り直しが保存済みの一覧を消し終えてから植え直す
      expect(await waitForSavedPageCleared(page)).toBeNull();
      await plantStockItems(page);

      await context.setOffline(true);
      try {
        await page.reload();
        await expect(page.locator("#planted")).toHaveText(PLANTED_MARKER);
      } finally {
        await context.setOffline(false);
      }
    });

    test("/stock-items 以外の HTML は /stock-items 用の保存先に入らない", async ({
      page,
    }) => {
      await waitForController(page);
      await page.goto("/health");

      const keys = await page.evaluate(async (cacheName) => {
        const cache = await caches.open(cacheName);
        return (await cache.keys()).map((r) => new URL(r.url).pathname);
      }, PAGE_CACHE);
      expect(keys).not.toContain("/health");
    });
  });
});
