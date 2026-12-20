// Minimal in-memory CacheStorage for tests that need to observe whether a
// named cache (e.g. the saved /stock-items page) exists or was deleted.
// Install with `vi.stubGlobal("caches", createFakeCacheStorage())` and undo
// with `vi.unstubAllGlobals()`.

type RequestKey = RequestInfo | URL;

function toKey(request: RequestKey): string {
  if (typeof request === "string") {
    return new URL(request, "http://localhost").toString();
  }
  if (request instanceof URL) return request.toString();
  return new URL(request.url, "http://localhost").toString();
}

export class FakeCache {
  readonly entries = new Map<string, Response>();

  async match(request: RequestKey): Promise<Response | undefined> {
    return this.entries.get(toKey(request))?.clone();
  }

  async put(request: RequestKey, response: Response): Promise<void> {
    this.entries.set(toKey(request), response);
  }

  async delete(request: RequestKey): Promise<boolean> {
    return this.entries.delete(toKey(request));
  }

  async keys(): Promise<Request[]> {
    return [...this.entries.keys()].map((url) => new Request(url));
  }
}

export class FakeCacheStorage {
  readonly stores = new Map<string, FakeCache>();

  async open(name: string): Promise<FakeCache> {
    let cache = this.stores.get(name);
    if (!cache) {
      cache = new FakeCache();
      this.stores.set(name, cache);
    }
    return cache;
  }

  async has(name: string): Promise<boolean> {
    return this.stores.has(name);
  }

  async delete(name: string): Promise<boolean> {
    return this.stores.delete(name);
  }

  async keys(): Promise<string[]> {
    return [...this.stores.keys()];
  }

  async match(request: RequestKey): Promise<Response | undefined> {
    for (const cache of this.stores.values()) {
      const hit = await cache.match(request);
      if (hit) return hit;
    }
    return undefined;
  }

  // Whether a saved entry for `path` exists in cache `name`, regardless of
  // how the code under test chose to remove it (deleting the whole cache or
  // only the entry both count as "gone").
  hasEntry(name: string, path: string): boolean {
    return this.stores.get(name)?.entries.has(toKey(path)) ?? false;
  }
}

export async function createFakeCacheStorageWithSavedStockItems(): Promise<FakeCacheStorage> {
  const storage = new FakeCacheStorage();
  const page = await storage.open("pantry-stock-items-page");
  await page.put(
    "/stock-items",
    new Response('<main data-stock-snapshot-at="1">old</main>', {
      headers: { "content-type": "text/html" },
    }),
  );
  const other = await storage.open("pantry-static-assets");
  await other.put("/icon-192.png", new Response("png"));
  return storage;
}
