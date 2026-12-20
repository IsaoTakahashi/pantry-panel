import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeCacheStorage } from "@/test-utils/fakeCacheStorage";
import {
  clearStockItemsPageCache,
  stockItemsPageCachePlugin,
} from "./stockItemsPageCache";

// design D7: a revalidation that began before the saved list was cleared must
// not write the previous user's / group's HTML back after the clear.

const STOCK_HTML = `<div data-stock-snapshot-at="1766200000000">醤油</div>`;

type CacheWillUpdateParam = Parameters<
  NonNullable<typeof stockItemsPageCachePlugin.cacheWillUpdate>
>[0];
type HandlerWillStartParam = Parameters<
  NonNullable<typeof stockItemsPageCachePlugin.handlerWillStart>
>[0];

async function startRevalidation(): Promise<Record<string, unknown>> {
  const state: Record<string, unknown> = {};
  await stockItemsPageCachePlugin.handlerWillStart?.({
    state,
  } as unknown as HandlerWillStartParam);
  return state;
}

async function finishRevalidation(state: Record<string, unknown>) {
  return stockItemsPageCachePlugin.cacheWillUpdate?.({
    request: new Request("http://localhost/stock-items"),
    response: new Response(STOCK_HTML, { status: 200 }),
    state,
  } as unknown as CacheWillUpdateParam);
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("破棄より前に始まった裏の取り直しは保存しない", () => {
  it("破棄の後に完了しても、破棄より前に始めた取り直しの応答は保存されない", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    vi.stubGlobal("caches", new FakeCacheStorage());

    const state = await startRevalidation();
    vi.setSystemTime(2_000);
    await clearStockItemsPageCache();
    vi.setSystemTime(3_000);

    expect((await finishRevalidation(state)) ?? null).toBeNull();
  });

  it("破棄の後に始めた取り直しの応答は保存される", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    vi.stubGlobal("caches", new FakeCacheStorage());
    await clearStockItemsPageCache();

    vi.setSystemTime(2_000);
    const state = await startRevalidation();
    vi.setSystemTime(3_000);

    expect(await finishRevalidation(state)).toBeTruthy();
  });

  it("一度も破棄していなければ保存される", async () => {
    vi.stubGlobal("caches", new FakeCacheStorage());
    const state = await startRevalidation();
    expect(await finishRevalidation(state)).toBeTruthy();
  });
});
