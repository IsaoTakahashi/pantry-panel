import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fetchStockItems, HttpError } from "@/lib/api";
import { clearStockItemsPageCache } from "@/lib/stockItemsPageCache";
import { refreshAccessToken } from "@/lib/supabaseClient";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";
import type { StockItem } from "@/types/stockItem";
import { useStockItems } from "./useStockItems";

vi.mock("@/lib/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/api")>()),
  fetchStockItems: vi.fn(),
}));
vi.mock("@/lib/authApi");
vi.mock("@/lib/useStockItemsRealtime");
vi.mock("@/lib/stockItemsPageCache");
vi.mock("@/lib/supabaseClient");

function item(id: string, name: string): StockItem {
  return {
    id,
    name,
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sortedAt: "2026-01-01T00:00:00Z",
  };
}

const savedItems = [item("1", "醤油")];
const latestItems = [item("2", "砂糖")];
const FIVE_MINUTES = 5 * 60_000;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderStale(
  onAccessDenied = vi.fn(),
  initial: { groupId: string; token: string } = {
    groupId: "group-x",
    token: "token-1",
  },
) {
  const renderedAt = Date.now() - FIVE_MINUTES;
  return {
    onAccessDenied,
    ...renderHook(
      ({ groupId, token }) =>
        useStockItems(token, groupId, vi.fn(), true, savedItems, {
          renderedAt,
          onAccessDenied,
        }),
      { initialProps: initial },
    ),
  };
}

function captureRealtimeCallback(): () => (() => void) | undefined {
  let onChange: (() => void) | undefined;
  vi.mocked(useStockItemsRealtime).mockImplementation((cb) => {
    onChange = cb;
  });
  return () => onChange;
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("取得の順序: 新しい取得が未着のうちに古い取得が成功した場合", () => {
  it("メインの取得が先に返れば反映され、後から届く再取得の結果で置き換わる", async () => {
    const main = deferred<StockItem[]>();
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockReturnValueOnce(main.promise)
      .mockReturnValueOnce(refetch.promise);
    const onChange = captureRealtimeCallback();
    const { result } = renderHook(() =>
      useStockItems("token-1", "group-x", vi.fn(), true, null),
    );
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    act(() => onChange()?.());

    await act(async () => main.resolve(savedItems));
    expect(result.current.items).toEqual(savedItems);
    expect(result.current.loading).toBe(false);

    await act(async () => refetch.resolve(latestItems));
    expect(result.current.items).toEqual(latestItems);
  });

  it("メインの取得が先に返り、後から始めた再取得が失敗しても、一覧は空にならない", async () => {
    const main = deferred<StockItem[]>();
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockReturnValueOnce(main.promise)
      .mockReturnValueOnce(refetch.promise);
    const onChange = captureRealtimeCallback();
    const { result } = renderHook(() =>
      useStockItems("token-1", "group-x", vi.fn(), true, null),
    );
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    act(() => onChange()?.());

    await act(async () => main.resolve(savedItems));
    await act(async () => refetch.reject(new TypeError("Failed to fetch")));

    expect(result.current.items).toEqual(savedItems);
    expect(result.current.error).toBeNull();
  });

  it("古い一覧の表示中、先に始めた取得が先に返れば印が消える", async () => {
    const first = deferred<StockItem[]>();
    const second = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const onChange = captureRealtimeCallback();
    const { result } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    expect(result.current.staleAgeMs).not.toBeNull();
    act(() => onChange()?.());

    await act(async () => first.resolve(latestItems));

    expect(result.current.items).toEqual(latestItems);
    expect(result.current.staleAgeMs).toBeNull();
  });
});

describe("拒否された最新の取得: 403", () => {
  it("保存済みの一覧を消して onAccessDenied(403) を呼び、所属が残って別のグループに確定すればその在庫に切り替わる", async () => {
    vi.mocked(fetchStockItems).mockRejectedValueOnce(new HttpError(403));
    const { result, onAccessDenied, rerender } = renderStale();

    await waitFor(() => expect(onAccessDenied).toHaveBeenCalledWith(403));
    expect(clearStockItemsPageCache).toHaveBeenCalledTimes(1);
    expect(refreshAccessToken).not.toHaveBeenCalled();

    vi.mocked(fetchStockItems).mockResolvedValueOnce(latestItems);
    rerender({ groupId: "group-y", token: "token-1" });

    await waitFor(() => expect(result.current.items).toEqual(latestItems));
    expect(fetchStockItems).toHaveBeenLastCalledWith("token-1", "group-y");
    expect(result.current.staleAgeMs).toBeNull();
    expect(result.current.error).toBeNull();
  });
});

describe("拒否が確定したあとの一覧", () => {
  it("403 で拒否が確定したら、所属の取り直しが失敗しても（グループが変わらなくても）一覧は空で印もない", async () => {
    vi.mocked(fetchStockItems).mockRejectedValueOnce(new HttpError(403));
    const { result, onAccessDenied } = renderStale();

    await waitFor(() => expect(onAccessDenied).toHaveBeenCalledWith(403));

    expect(result.current.items).toEqual([]);
    expect(result.current.staleAgeMs).toBeNull();
  });
});

describe("拒否された最新の取得: 401", () => {
  it("トークンを更新して新しいトークンで 1 回取り直し、通れば置き換えて印を消す。サインアウトしない", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new HttpError(401))
      .mockResolvedValueOnce(latestItems);
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    const { result, onAccessDenied } = renderStale();

    await waitFor(() => expect(result.current.items).toEqual(latestItems));

    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(fetchStockItems).toHaveBeenLastCalledWith("token-2", "group-x");
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(result.current.staleAgeMs).toBeNull();
    expect(onAccessDenied).not.toHaveBeenCalled();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
  });

  it("更新後も 401 なら、保存済みの一覧を消して onAccessDenied(401) を呼ぶ。取り直しは 1 回だけ", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    const { onAccessDenied } = renderStale();

    await waitFor(() => expect(onAccessDenied).toHaveBeenCalledWith(401));

    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(clearStockItemsPageCache).toHaveBeenCalledTimes(1);
  });

  it("トークンを更新できなければ、取り直さずに保存済みの一覧を消して onAccessDenied(401) を呼ぶ", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "denied" });
    const { onAccessDenied } = renderStale();

    await waitFor(() => expect(onAccessDenied).toHaveBeenCalledWith(401));

    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(clearStockItemsPageCache).toHaveBeenCalledTimes(1);
  });

  it("更新後の取り直しが圏外で失敗しても、一覧と印を残し、消去もしない", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new HttpError(401))
      .mockRejectedValueOnce(new TypeError("Failed to fetch"));
    vi.mocked(refreshAccessToken).mockResolvedValue({
      kind: "refreshed",
      token: "token-2",
    });
    const { result, onAccessDenied } = renderStale();

    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));
    await act(async () => {});

    expect(result.current.items).toEqual(savedItems);
    expect(result.current.staleAgeMs).not.toBeNull();
    expect(onAccessDenied).not.toHaveBeenCalled();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
  });
});

describe("拒否された最新の取得: 401 で更新が圏外のとき", () => {
  it("一覧と印を残し、消去もサインアウトもしない。取り直しもしない", async () => {
    vi.mocked(fetchStockItems).mockRejectedValue(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "offline" });
    const { result, onAccessDenied } = renderStale();

    await waitFor(() => expect(refreshAccessToken).toHaveBeenCalledTimes(1));
    await act(async () => {});

    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.items).toEqual(savedItems);
    expect(result.current.staleAgeMs).not.toBeNull();
    expect(onAccessDenied).not.toHaveBeenCalled();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
  });
});

describe("古い一覧の表示中に取得の条件が変わったとき", () => {
  it("グループが変わると Loading になり、旧グループの一覧は出ない", async () => {
    const first = deferred<StockItem[]>();
    const second = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    const { result, rerender } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));

    rerender({ groupId: "group-y", token: "token-1" });

    await waitFor(() => expect(result.current.loading).toBe(true));
    expect(result.current.items).toEqual([]);
    expect(result.current.staleAgeMs).toBeNull();

    await act(async () => second.resolve(latestItems));
    expect(result.current.items).toEqual(latestItems);
    expect(result.current.loading).toBe(false);
  });

  // スライディング更新（sliding-refresh-skip-middleware D5）でトークンの値だけが
  // 変わっても、取り直さず、旧一覧と印を残したまま、進行中の取得の結果で印を消す。
  it("トークンだけが変わったときは取り直さず、Loading にならず、旧一覧と印が残り、進行中の取得が届けば置き換わる", async () => {
    const first = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(first.promise);
    const { result, rerender } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));

    rerender({ groupId: "group-x", token: "token-2" });
    await act(async () => {});

    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeNull();
    expect(result.current.items).toEqual(savedItems);
    expect(result.current.staleAgeMs).not.toBeNull();

    await act(async () => first.resolve(latestItems));

    expect(result.current.items).toEqual(latestItems);
    expect(result.current.staleAgeMs).toBeNull();
  });

  it("トークン更新中にグループが変わったら、更新後の取り直しの結果は前のグループのものとして捨てる", async () => {
    const xRetry = deferred<StockItem[]>();
    const refresh = deferred<{ kind: "refreshed"; token: string }>();
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new HttpError(401))
      .mockResolvedValueOnce(latestItems)
      .mockReturnValueOnce(xRetry.promise);
    vi.mocked(refreshAccessToken).mockReturnValue(refresh.promise);
    const { result, rerender } = renderStale();
    await waitFor(() => expect(refreshAccessToken).toHaveBeenCalledTimes(1));

    rerender({ groupId: "group-y", token: "token-1" });
    await waitFor(() => expect(result.current.items).toEqual(latestItems));

    await act(async () =>
      refresh.resolve({ kind: "refreshed", token: "token-2" }),
    );
    await act(async () => xRetry.resolve(savedItems));

    expect(result.current.items).toEqual(latestItems);
  });

  it("グループ切り替え前に始まった Realtime の再取得が切り替え後に届いても、前のグループの一覧は反映しない", async () => {
    const xRefetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockResolvedValueOnce(savedItems)
      .mockReturnValueOnce(xRefetch.promise)
      .mockResolvedValueOnce(latestItems);
    const onChange = captureRealtimeCallback();
    const { result, rerender } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    act(() => onChange()?.());

    rerender({ groupId: "group-y", token: "token-1" });
    await waitFor(() => expect(result.current.items).toEqual(latestItems));

    await act(async () => xRefetch.resolve(savedItems));

    expect(result.current.items).toEqual(latestItems);
  });
});

describe("古い一覧の表示中にグループが変わった直後の描画", () => {
  it("旧グループの一覧と印を返さず、Loading として描く", async () => {
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    const renderedAt = Date.now() - FIVE_MINUTES;
    const seen: { items: StockItem[]; loading: boolean }[] = [];
    const { rerender } = renderHook(
      ({ groupId }) => {
        const state = useStockItems(
          "token-1",
          groupId,
          vi.fn(),
          true,
          savedItems,
          { renderedAt },
        );
        seen.push({ items: state.items, loading: state.loading });
        return state;
      },
      { initialProps: { groupId: "group-x" } },
    );
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    seen.length = 0;

    rerender({ groupId: "group-y" });

    expect(seen[0]).toEqual({ items: [], loading: true });
  });
});

describe("古い一覧の取得が圏外で失敗したあと通信が戻ったとき", () => {
  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
  }

  afterEach(() => setVisibility("visible"));

  it("online で最新の取得をやり直し、反映されたら印が消える", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(latestItems);
    const { result } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});
    expect(result.current.staleAgeMs).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(result.current.items).toEqual(latestItems);
    expect(result.current.staleAgeMs).toBeNull();
  });

  it("visible に戻ったときも取り直す。hidden のときは取り直さない", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce(latestItems);
    const { result } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});

    setVisibility("hidden");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(1);

    setVisibility("visible");
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(result.current.staleAgeMs).toBeNull();
  });

  it("取り直しが進行中なら重ねない。失敗したら次のイベントでやり直せる", async () => {
    const retry = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(retry.promise)
      .mockResolvedValueOnce(latestItems);
    const { result } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("online"));
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    await act(async () => retry.reject(new TypeError("Failed to fetch")));
    expect(result.current.staleAgeMs).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.items).toEqual(latestItems);
    expect(result.current.staleAgeMs).toBeNull();
  });

  it("古い一覧を表示していないときは、online でも取り直さない", async () => {
    vi.mocked(fetchStockItems).mockResolvedValue(latestItems);
    const { result } = renderStale();
    await waitFor(() => expect(result.current.staleAgeMs).toBeNull());
    expect(fetchStockItems).toHaveBeenCalledTimes(1);

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    expect(fetchStockItems).toHaveBeenCalledTimes(1);
  });

  it("取り直しが 401 で更新も拒否されたら、保存済みの一覧を消して onAccessDenied を呼ぶ", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new HttpError(401));
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "denied" });
    const { onAccessDenied } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    expect(clearStockItemsPageCache).toHaveBeenCalled();
    expect(onAccessDenied).toHaveBeenCalledWith(401);
  });

  it("トークンがまだ無いときは、online でも取り直さない", async () => {
    const { result } = renderStale(vi.fn(), { groupId: "group-x", token: "" });
    await act(async () => {});
    expect(result.current.staleAgeMs).not.toBeNull();

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    expect(fetchStockItems).not.toHaveBeenCalled();
  });

  it("取り直し中にアンマウントされたら、後から 401 で拒否されても消去・onAccessDenied をしない", async () => {
    const retry = deferred<StockItem[]>();
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockReturnValueOnce(retry.promise);
    vi.mocked(refreshAccessToken).mockResolvedValue({ kind: "denied" });
    const { onAccessDenied, unmount } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    unmount();
    await act(async () => retry.reject(new HttpError(401)));

    expect(refreshAccessToken).not.toHaveBeenCalled();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
    expect(onAccessDenied).not.toHaveBeenCalled();
  });

  it("拒否が確定した後は、online が来ても取り直さず、消去・onAccessDenied を繰り返さない", async () => {
    vi.mocked(fetchStockItems)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockRejectedValueOnce(new HttpError(403));
    const { onAccessDenied } = renderStale();
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    await act(async () => {});

    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });

    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(onAccessDenied).toHaveBeenCalledTimes(1);
    expect(clearStockItemsPageCache).toHaveBeenCalledTimes(1);
  });
});
