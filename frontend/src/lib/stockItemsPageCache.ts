import type { SerwistPlugin } from "serwist";

// This module runs both in the page (clearing) and in the Service Worker
// (the plugin), so it must not touch DOM APIs.

export const STOCK_ITEMS_PAGE_CACHE = "pantry-stock-items-page";

// Holds the time of the last clear. A revalidation that began before it must
// not write back the previous user's / group's HTML (design D7). Page and SW
// share one device clock, so the two timestamps are comparable.
const META_CACHE = "pantry-stock-items-meta";
const CLEARED_AT_KEY = "/stock-items-cleared-at";

const SNAPSHOT_MARKER = /data-stock-snapshot-at="\d+"/;
const AUTH_REDIRECT =
  /NEXT_REDIRECT;(?:replace|push);(?:\/auth\/clear-session|\/login|\/no-group)(?:[;?]|$)/;

export function isCacheableStockItemsHtml(html: string): boolean {
  return SNAPSHOT_MARKER.test(html);
}

export function isAuthRedirectHtml(html: string): boolean {
  return AUTH_REDIRECT.test(html);
}

export async function clearStockItemsPageCache(): Promise<void> {
  if (typeof caches === "undefined") return;
  try {
    const meta = await caches.open(META_CACHE);
    await meta.put(CLEARED_AT_KEY, new Response(String(Date.now())));
    await caches.delete(STOCK_ITEMS_PAGE_CACHE);
  } catch {
    // Storage can be unavailable (private mode, quota). Clearing must never
    // block sign-out or navigation.
  }
}

async function readClearedAt(): Promise<number> {
  const meta = await caches.open(META_CACHE);
  const saved = await meta.match(CLEARED_AT_KEY);
  return saved ? Number(await saved.text()) : 0;
}

// Serwist always passes the per-request plugin state; its type just marks it
// optional.
type RevalidationState = { startedAt: number };

export const stockItemsPageCachePlugin: SerwistPlugin = {
  handlerWillStart: async ({ state }) => {
    (state as RevalidationState).startedAt = Date.now();
  },

  // Keep a single entry whatever the query string (e.g. ?utm_source=...).
  cacheKeyWillBeUsed: async ({ request }) => {
    const url = new URL(request.url);
    return `${url.origin}${url.pathname}`;
  },

  // Supplying our own cacheWillUpdate drops Serwist's default plugin that
  // stores 200 and status 0, so every case is decided here.
  cacheWillUpdate: async ({ response, state }) => {
    // opaqueredirect (status 0): the next.config redirect rule sent a request
    // without a session cookie to /login. Not storable, and the saved list
    // must go. An expired token is not a redirect: SSR renders 200 without
    // initial items (no marker), so the saved list stays and the page's own
    // fetch refreshes the token.
    if (response.status === 0) {
      await clearStockItemsPageCache();
      return null;
    }
    if (response.status !== 200) return null;

    // Reading the ~260KB body can take hundreds of ms on mobile, so the clear
    // time is checked after it. cacheDidUpdate covers a clear that lands
    // between this return and the write.
    const html = await response.clone().text();
    if (isCacheableStockItemsHtml(html)) {
      return (state as RevalidationState).startedAt < (await readClearedAt())
        ? null
        : response;
    }
    if (isAuthRedirectHtml(html)) await clearStockItemsPageCache();
    return null;
  },

  cacheDidUpdate: async ({ cacheName, request, state }) => {
    if ((state as RevalidationState).startedAt < (await readClearedAt())) {
      await (await caches.open(cacheName)).delete(request);
    }
  },
};
