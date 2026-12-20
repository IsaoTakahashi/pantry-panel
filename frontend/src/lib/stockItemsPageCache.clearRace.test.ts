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

type CacheDidUpdateParam = Parameters<
  NonNullable<typeof stockItemsPageCachePlugin.cacheDidUpdate>
>[0];

function chunkedResponse(
  first: string,
  second: string,
  gate: Promise<void>,
): Response {
  const encoder = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      controller.enqueue(encoder.encode(first));
      await gate;
      controller.enqueue(encoder.encode(second));
      controller.close();
    },
  });
  return new Response(body, { status: 200 });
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

  it("本文を読んでいる途中で破棄されても、前のグループの応答は保存されない", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    vi.stubGlobal("caches", new FakeCacheStorage());
    const state = await startRevalidation();

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finishing = stockItemsPageCachePlugin.cacheWillUpdate?.({
      request: new Request("http://localhost/stock-items"),
      response: chunkedResponse(
        `<div data-stock-snapshot-at="1766200000000">`,
        "醤油</div>",
        gate,
      ),
      state,
    } as unknown as CacheWillUpdateParam);

    vi.setSystemTime(2_000);
    await clearStockItemsPageCache();
    vi.setSystemTime(3_000);
    release();

    expect((await finishing) ?? null).toBeNull();
  });

  it("保存の判断のあとで破棄された場合は、書き込まれた応答を cacheDidUpdate が消す", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(1_000);
    const storage = new FakeCacheStorage();
    vi.stubGlobal("caches", storage);
    const state = await startRevalidation();
    const page = await storage.open("pantry-stock-items-page");
    const request = new Request("http://localhost/stock-items");
    await page.put(request, new Response(STOCK_HTML));

    vi.setSystemTime(2_000);
    await clearStockItemsPageCache();
    // clear deleted the whole cache; model the late write that followed it
    const rewritten = await storage.open("pantry-stock-items-page");
    await rewritten.put(request, new Response(STOCK_HTML));

    await stockItemsPageCachePlugin.cacheDidUpdate?.({
      cacheName: "pantry-stock-items-page",
      request,
      state,
    } as unknown as CacheDidUpdateParam);

    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      false,
    );
  });

  it("破棄されていなければ cacheDidUpdate は書き込まれた応答を残す", async () => {
    const storage = new FakeCacheStorage();
    vi.stubGlobal("caches", storage);
    const state = await startRevalidation();
    const request = new Request("http://localhost/stock-items");
    await (await storage.open("pantry-stock-items-page")).put(
      request,
      new Response(STOCK_HTML),
    );

    await stockItemsPageCachePlugin.cacheDidUpdate?.({
      cacheName: "pantry-stock-items-page",
      request,
      state,
    } as unknown as CacheDidUpdateParam);

    expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
      true,
    );
  });
});
