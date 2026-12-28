import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStockItem,
  deleteStockItem,
  fetchStockItems,
  HttpError,
  updateStockItem,
} from "@/lib/api";
import { createGroup, updateGroupName } from "@/lib/authApi";
import { clearStockItemsPageCache } from "@/lib/stockItemsPageCache";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";
import type { StockItem } from "@/types/stockItem";
import { useStockItems } from "./useStockItems";

// Issue #371: 変更 API が成功したら一覧を全件取り直さず、API の応答で手元の
// items を書き換える。手元の書き換えも取得と同じ通し番号に乗せ、書き換えより
// 前に始めた取得の応答は捨てる（design D2）。

vi.mock("@/lib/api");
vi.mock("@/lib/authApi");
vi.mock("@/lib/useStockItemsRealtime");
vi.mock("@/lib/stockItemsPageCache");
vi.mock("@/lib/supabaseClient");

function item(
  id: string,
  name: string,
  sortedAt: string,
  overrides: Partial<StockItem> = {},
): StockItem {
  return {
    id,
    name,
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-12-01T00:00:00Z",
    updatedAt: "2026-12-01T00:00:00Z",
    sortedAt,
    ...overrides,
  };
}

// サーバーの並び（sortedAt 降順）。
const shoyu = item("1", "醤油", "2026-12-20T03:00:00Z");
const miso = item("2", "味噌", "2026-12-20T02:00:00Z");
const sato = item("3", "砂糖", "2026-12-20T01:00:00Z");
const serverList = [shoyu, miso, sato];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// initialItems は effect の依存なので、描画ごとに作り直さない
const staleInitial = [shoyu, sato];

// vi.mock("@/lib/api") は HttpError の constructor も空にするので status を足す
function forbidden() {
  return Object.assign(new HttpError(403), { status: 403 });
}

// 古い一覧と印を出し、マウント時の取得 A を保留にしたまま描画する。
function renderStaleWithMountPending() {
  const mount = deferred<StockItem[]>();
  vi.mocked(fetchStockItems).mockReturnValueOnce(mount.promise);
  const onAccessDenied = vi.fn();
  const renderedAt = Date.now() - 5 * 60_000;
  const rendered = renderHook(() =>
    useStockItems("test-token", "group-1", vi.fn(), true, staleInitial, {
      renderedAt,
      onAccessDenied,
    }),
  );
  return { ...rendered, mount, onAccessDenied };
}

// 古い一覧の表示中の変更 API の応答（#397）。
const satoWantedResponse = {
  ...sato,
  wantToBuy: true,
  sortedAt: "2026-12-20T04:00:00Z",
};
const satoWithImage = { ...sato, imageUrl: "https://x/a.jpg" };
const satoRenamed = { ...sato, name: "上白糖" };
const mirin = item("new", "みりん", "2026-12-20T04:00:00Z");

function byId(items: StockItem[], id: string) {
  return items.find((i) => i.id === id);
}

// Realtime のコールバックは effectiveGroupId が変わると作り直されるので、
// いつも最後に渡されたものを使う。
function triggerRealtime() {
  const onChange = vi.mocked(useStockItemsRealtime).mock.calls.at(-1)?.[0];
  if (!onChange) throw new Error("Realtime の購読が登録されていない");
  onChange();
}

async function renderLoaded(list: StockItem[] = serverList) {
  vi.mocked(fetchStockItems).mockResolvedValue(list);
  const rendered = renderHook(() =>
    useStockItems("test-token", "group-1", vi.fn(), true, null),
  );
  await waitFor(() => expect(rendered.result.current.items).toEqual(list));
  expect(fetchStockItems).toHaveBeenCalledTimes(1);
  return rendered;
}

afterEach(() => {
  vi.resetAllMocks();
});

describe("変更の成功は全件を取り直さず、API の応答で一覧に反映する", () => {
  it("handleCreate: 作成した商品が sortedAt 降順の位置に加わり、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    vi.mocked(createStockItem).mockResolvedValue(created);

    await act(async () => {
      await result.current.handleCreate("みりん", "調味料", false, null, null);
    });

    expect(result.current.items).toEqual([created, shoyu, miso, sato]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("handleCreate（画像あり）: 画像の更新の応答で置き換えた商品が加わり、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    const withImage = { ...created, imageUrl: "https://example.com/m.jpg" };
    vi.mocked(createStockItem).mockResolvedValue(created);
    vi.mocked(updateStockItem).mockResolvedValue(withImage);

    await act(async () => {
      await result.current.handleCreate(
        "みりん",
        "調味料",
        false,
        "https://example.com/m.jpg",
        null,
      );
    });

    expect(result.current.items).toEqual([withImage, shoyu, miso, sato]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
  });

  it("handleCreate（画像あり）: 画像の更新だけが失敗しても、作成した商品（画像なし）は加わり、投げずに mutationError に出す", async () => {
    const { result } = await renderLoaded();
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    vi.mocked(createStockItem).mockResolvedValue(created);
    vi.mocked(updateStockItem).mockRejectedValue(new Error("HTTP 500"));

    await act(async () => {
      await expect(
        result.current.handleCreate(
          "みりん",
          "調味料",
          false,
          "https://example.com/m.jpg",
          null,
        ),
      ).resolves.toBeUndefined();
    });

    expect(result.current.items).toEqual([created, shoyu, miso, sato]);
    expect(result.current.mutationError).toBe(
      "商品は追加しましたが、画像を設定できませんでした",
    );
    expect(result.current.error).toBeNull();
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
  });

  it.each([
    {
      name: "画像なし",
      imageUrl: null,
      setup: () => {},
    },
    {
      name: "画像の更新が成功",
      imageUrl: "https://example.com/m.jpg",
      setup: () =>
        vi.mocked(updateStockItem).mockResolvedValue(
          item("new", "みりん", "2026-12-20T04:00:00Z", {
            imageUrl: "https://example.com/m.jpg",
          }),
        ),
    },
  ])(
    "handleCreate（$name）: 出ている mutationError を消さない",
    async ({ imageUrl, setup }) => {
      const { result } = await renderLoaded();
      const [, remove] = mutationCases;
      remove.fail();
      await remove.run(result);
      expect(result.current.mutationError).toBe("削除できませんでした");
      vi.mocked(createStockItem).mockResolvedValue(
        item("new", "みりん", "2026-12-20T04:00:00Z"),
      );
      setup();

      await act(async () => {
        await result.current.handleCreate(
          "みりん",
          "調味料",
          false,
          imageUrl,
          null,
        );
      });

      expect(result.current.mutationError).toBe("削除できませんでした");
      expect(result.current.items.map((i) => i.id)).toContain("new");
    },
  );

  it("handleSave: 応答の商品で同じ位置のカードが置き換わり、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    const renamed = { ...miso, name: "合わせ味噌", category: "発酵食品" };
    vi.mocked(updateStockItem).mockResolvedValue(renamed);

    act(() => {
      result.current.handleOpenEdit(miso);
    });
    await act(async () => {
      await result.current.handleSave("合わせ味噌", "発酵食品");
    });

    expect(result.current.items).toEqual([shoyu, renamed, sato]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("handleImageSelect: 応答の商品で置き換わり、画像の編集が閉じ、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    const withImage = { ...sato, imageUrl: "https://example.com/s.jpg" };
    vi.mocked(updateStockItem).mockResolvedValue(withImage);

    act(() => {
      result.current.handleOpenImageEdit(sato);
    });
    await act(async () => {
      await result.current.handleImageSelect("https://example.com/s.jpg");
    });

    expect(result.current.items).toEqual([shoyu, miso, withImage]);
    expect(result.current.imageEditingItem).toBeNull();
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("handleConfirmDelete: 削除した商品が取り除かれ、確認が閉じ、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);

    act(() => {
      result.current.handleDelete(miso);
    });
    await act(async () => {
      await result.current.handleConfirmDelete();
    });

    expect(result.current.items).toEqual([shoyu, sato]);
    expect(result.current.confirmDeleteItem).toBeNull();
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("handleToggleWantToBuy（true にする）: 応答の sortedAt で先頭に移り、一覧は取り直さない", async () => {
    const { result } = await renderLoaded();
    const toggled = {
      ...sato,
      wantToBuy: true,
      sortedAt: "2026-12-20T05:00:00.5Z",
    };
    vi.mocked(updateStockItem).mockResolvedValue(toggled);

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });

    expect(updateStockItem).toHaveBeenCalledWith(
      "3",
      { wantToBuy: true },
      "test-token",
      "group-1",
    );
    expect(result.current.items).toEqual([toggled, shoyu, miso]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
    expect(result.current.error).toBeNull();
  });

  it("handleToggleWantToBuy（false にする）: 位置は変わらず応答の商品に置き換わり、一覧は取り直さない", async () => {
    const wanted = { ...miso, wantToBuy: true };
    const { result } = await renderLoaded([shoyu, wanted, sato]);
    const toggled = {
      ...wanted,
      wantToBuy: false,
      updatedAt: "2026-12-20T06:00:00Z",
    };
    vi.mocked(updateStockItem).mockResolvedValue(toggled);

    await act(async () => {
      await result.current.handleToggleWantToBuy(wanted);
    });

    expect(result.current.items).toEqual([shoyu, toggled, sato]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
  });
});

describe("買いたい切り替えの失敗は、対象の商品だけをもとに戻す", () => {
  it("失敗までの間に Realtime の再取得で他の商品が変わっていても、その変更は残り、対象の wantToBuy だけが戻る", async () => {
    const { result } = await renderLoaded();
    const pendingToggle = deferred<StockItem>();
    vi.mocked(updateStockItem).mockReturnValue(pendingToggle.promise);

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    // 楽観的に切り替わる
    expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
      true,
    );

    // 別の端末で醤油の名前が変わり、Realtime の再取得がそれを反映する
    const shoyuRenamed = { ...shoyu, name: "濃口醤油" };
    vi.mocked(fetchStockItems).mockResolvedValue([shoyuRenamed, miso, sato]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(result.current.items.find((i) => i.id === "1")?.name).toBe(
        "濃口醤油",
      ),
    );

    await act(async () => {
      pendingToggle.reject(new Error("更新に失敗しました"));
      await togglePromise;
    });

    expect(result.current.items).toEqual([shoyuRenamed, miso, sato]);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
  });

  it("他に変更がなければ、押す前の一覧に戻りエラーが出る", async () => {
    const { result } = await renderLoaded();
    vi.mocked(updateStockItem).mockRejectedValue(
      new Error("更新に失敗しました"),
    );

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });

    expect(result.current.items).toEqual(serverList);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
  });
});

// Issue #338: 失敗時の書き戻しは押す前の値で上書きするので、押した後に届いた
// サーバーの値（他の端末の切り替えや、サーバーでは成功していた PATCH）を消して
// しまう。書き戻したあとに一覧を 1 回取り直し、サーバーの値で落ち着かせる。
describe("買いたい切り替えの失敗のあと、一覧を取り直してサーバーの値で落ち着く", () => {
  const satoWanted = {
    ...sato,
    wantToBuy: true,
    sortedAt: "2026-12-20T04:00:00Z",
    updatedAt: "2026-12-20T05:00:00Z",
  };
  const serverListWanted = [satoWanted, shoyu, miso];

  it("PATCH の保留中に別の端末が同じ商品を true にしていたら、失敗のあとの取り直しで true に落ち着く", async () => {
    const { result } = await renderLoaded();
    const pendingToggle = deferred<StockItem>();
    vi.mocked(updateStockItem).mockReturnValue(pendingToggle.promise);

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });

    // 別の端末で砂糖が買いたいになり、Realtime の再取得がそれを反映する
    vi.mocked(fetchStockItems).mockResolvedValue(serverListWanted);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(result.current.items).toEqual(serverListWanted));
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    // 失敗のあとの取り直しは、応答を止めておいて書き戻しを先に見る
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);
    await act(async () => {
      pendingToggle.reject(new Error("更新に失敗しました"));
      await togglePromise;
    });

    // 対象の商品はいったん押す前の値に戻り、一覧の取り直しが 1 回始まる
    expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
      false,
    );
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(fetchStockItems).toHaveBeenCalledTimes(3);

    await act(async () => {
      refetch.resolve(serverListWanted);
    });

    expect(result.current.items).toEqual(serverListWanted);
    // 取り直しの成功では帯は消えない
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  it("他の端末の変更がなくても、PATCH がサーバーでは成功していたら、失敗のあとの取り直しで true に落ち着く", async () => {
    const { result } = await renderLoaded();
    // タイムアウトなどでクライアントには失敗が返るが、サーバーでは切り替わっている
    vi.mocked(updateStockItem).mockRejectedValue(
      new Error("タイムアウトしました"),
    );
    vi.mocked(fetchStockItems).mockResolvedValue(serverListWanted);

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });

    await waitFor(() => expect(result.current.items).toEqual(serverListWanted));
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
  });

  it("取り直しも失敗したら、書き戻した一覧と切り替えの失敗の帯が残り、error は null のまま", async () => {
    const { result } = await renderLoaded();
    vi.mocked(updateStockItem).mockRejectedValue(
      new Error("更新に失敗しました"),
    );
    vi.mocked(fetchStockItems).mockRejectedValue(
      new Error("商品を取得できませんでした"),
    );

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));
    // 取り直しの失敗が処理されるのを待つ
    await act(async () => {});

    expect(result.current.items).toEqual(serverList);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
    expect(result.current.loading).toBe(false);
  });

  it("取り直しより後に始めた Realtime の再取得が先に反映されたら、遅れて届いた取り直しの応答は捨てる", async () => {
    const { result } = await renderLoaded();
    vi.mocked(updateStockItem).mockRejectedValue(
      new Error("更新に失敗しました"),
    );
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    // 取り直しの応答が届く前に、別の端末の変更で Realtime の再取得が走り、先に届く
    const latest = [satoWanted, { ...shoyu, name: "濃口醤油" }, miso];
    vi.mocked(fetchStockItems).mockResolvedValue(latest);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(result.current.items).toEqual(latest));
    expect(fetchStockItems).toHaveBeenCalledTimes(3);

    // 取り直しの応答（Realtime の再取得より古い一覧）が遅れて届く
    await act(async () => {
      refetch.resolve(serverList);
    });

    expect(result.current.items).toEqual(latest);
  });
});

describe("手元の書き換えと取得の順序", () => {
  it("書き換えより前に始めた Realtime の再取得の応答は捨て、続けて取り直した最新の一覧で、他の端末の変更も作成した商品も残る", async () => {
    const { result } = await renderLoaded();
    const staleRefetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(staleRefetch.promise);

    act(() => {
      triggerRealtime();
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    // 書き換えで取得が捨てられる分、サーバーの最新を取り直す
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    const otherDeviceChange = { ...shoyu, name: "濃口醤油" };
    const latest = [created, otherDeviceChange, miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValue(latest);
    vi.mocked(createStockItem).mockResolvedValue(created);
    await act(async () => {
      await result.current.handleCreate("みりん", "調味料", false, null, null);
    });

    // 作成前に始めた再取得の応答（作成した商品を含まない）が遅れて届く
    await act(async () => {
      staleRefetch.resolve([otherDeviceChange, miso, sato]);
    });

    await waitFor(() => expect(result.current.items).toEqual(latest));
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  it("取得が進行中でなければ、変更のあとに取り直さない", async () => {
    const { result } = await renderLoaded();
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    vi.mocked(createStockItem).mockResolvedValue(created);

    await act(async () => {
      await result.current.handleCreate("みりん", "調味料", false, null, null);
    });

    expect(result.current.items).toEqual([created, shoyu, miso, sato]);
    expect(fetchStockItems).toHaveBeenCalledTimes(1);
  });

  it("書き換えのあとに始めた Realtime の再取得の応答は反映する", async () => {
    const { result } = await renderLoaded();
    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    vi.mocked(createStockItem).mockResolvedValue(created);

    await act(async () => {
      await result.current.handleCreate("みりん", "調味料", false, null, null);
    });

    // サーバー側では別の端末の変更も入っている
    const latest = [created, { ...shoyu, name: "濃口醤油" }, miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValue(latest);
    await act(async () => {
      triggerRealtime();
    });

    await waitFor(() => expect(result.current.items).toEqual(latest));
    // 初回 + Realtime の再取得だけ。作成のあとの取り直しはしない
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
  });
});

describe("変更の途中でグループが切り替わったら、手元の書き換えはしない", () => {
  const group2List = [item("g2", "米", "2026-12-20T00:00:00Z")];

  function renderWithGroup() {
    vi.mocked(fetchStockItems).mockImplementation(async (_token, groupId) =>
      groupId === "group-2" ? group2List : serverList,
    );
    return renderHook(
      ({ groupId }: { groupId: string }) =>
        useStockItems("test-token", groupId, vi.fn(), true, null),
      { initialProps: { groupId: "group-1" } },
    );
  }

  it("handleCreate: 切り替え後のグループの一覧に、前のグループで作成した商品は加わらない", async () => {
    const { result, rerender } = renderWithGroup();
    await waitFor(() => expect(result.current.items).toEqual(serverList));

    const pendingCreate = deferred<StockItem>();
    vi.mocked(createStockItem).mockReturnValue(pendingCreate.promise);
    let createPromise: Promise<void> | undefined;
    act(() => {
      createPromise = result.current.handleCreate(
        "みりん",
        "調味料",
        false,
        null,
        null,
      );
    });

    rerender({ groupId: "group-2" });
    await waitFor(() => expect(result.current.items).toEqual(group2List));

    await act(async () => {
      pendingCreate.resolve(item("new", "みりん", "2026-12-20T04:00:00Z"));
      await createPromise;
    });

    expect(result.current.items).toEqual(group2List);
  });

  it("handleConfirmDelete: 切り替え後のグループの一覧は書き換えない", async () => {
    const { result, rerender } = renderWithGroup();
    await waitFor(() => expect(result.current.items).toEqual(serverList));

    const pendingDelete = deferred<void>();
    vi.mocked(deleteStockItem).mockReturnValue(pendingDelete.promise);
    act(() => {
      result.current.handleDelete(shoyu);
    });
    let deletePromise: Promise<void> | undefined;
    act(() => {
      deletePromise = result.current.handleConfirmDelete();
    });

    rerender({ groupId: "group-2" });
    await waitFor(() => expect(result.current.items).toEqual(group2List));

    await act(async () => {
      pendingDelete.resolve();
      await deletePromise;
    });

    expect(result.current.items).toEqual(group2List);
  });
});

describe("古い一覧を表示中の変更は、全件を取り直して反映する", () => {
  const FIVE_MINUTES = 5 * 60_000;

  it("印が出ている間に削除すると、一覧が全件取り直された結果に置き換わり、印が消える", async () => {
    // マウント時の最新の取得は届かないまま（印が出続ける）
    vi.mocked(fetchStockItems).mockReturnValueOnce(new Promise(() => {}));
    // 描画時刻は SSR で一度だけ決まる値。再描画のたびに変えると古さの判定がやり直される。
    const renderedAt = Date.now() - FIVE_MINUTES;
    const { result } = renderHook(() =>
      useStockItems("test-token", "group-1", vi.fn(), true, serverList, {
        renderedAt,
      }),
    );
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    expect(fetchStockItems).toHaveBeenCalledTimes(1);

    const latest = [miso, item("4", "酢", "2026-12-20T00:30:00Z")];
    vi.mocked(fetchStockItems).mockResolvedValue(latest);
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);

    act(() => {
      result.current.handleDelete(shoyu);
    });
    await act(async () => {
      await result.current.handleConfirmDelete();
    });

    await waitFor(() => expect(result.current.items).toEqual(latest));
    expect(result.current.staleAgeMs).toBeNull();
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
  });

  // S-7（#397）
  it("handleCreate（画像あり）: 画像の更新と取り直しが失敗しても、作成した商品（画像なし）は加わり、投げずに mutationError に出す", async () => {
    vi.mocked(fetchStockItems).mockReturnValueOnce(new Promise(() => {}));
    const renderedAt = Date.now() - FIVE_MINUTES;
    const { result } = renderHook(() =>
      useStockItems("test-token", "group-1", vi.fn(), true, serverList, {
        renderedAt,
      }),
    );
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());

    const created = item("new", "みりん", "2026-12-20T04:00:00Z");
    vi.mocked(createStockItem).mockResolvedValue(created);
    vi.mocked(updateStockItem).mockRejectedValue(new Error("HTTP 500"));
    vi.mocked(fetchStockItems).mockRejectedValue(new Error("圏外"));

    await act(async () => {
      await expect(
        result.current.handleCreate(
          "みりん",
          "調味料",
          false,
          "https://example.com/m.jpg",
          null,
        ),
      ).resolves.toBeUndefined();
    });

    expect(updateStockItem).toHaveBeenCalledWith(
      "new",
      { imageUrl: "https://example.com/m.jpg" },
      "test-token",
      "group-1",
    );
    expect(result.current.items).toEqual([created, shoyu, miso, sato]);
    expect(result.current.staleAgeMs).not.toBeNull();
    expect(result.current.mutationError).toBe(
      "商品は追加しましたが、画像を設定できませんでした",
    );
  });
});

// Issue #396: 古い表示のマウント時の取得 A の保留中に、変更の後の全件取得や
// 切り替え失敗後の取り直し B が反映されたら、後から届く A の 403 で一覧を消さない。
describe("古い一覧を表示中の変更の後に反映した一覧は、マウント時の取得の拒否で消えない", () => {
  // S-3 (a)
  it("削除を確定した後の全件取得が反映された後にマウント時の取得が 403 で届いても、一覧を消さない", async () => {
    const { result, mount, onAccessDenied } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    const latest = [miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(latest);
    vi.mocked(deleteStockItem).mockResolvedValue(undefined);

    act(() => {
      result.current.handleDelete(shoyu);
    });
    await act(async () => {
      await result.current.handleConfirmDelete();
    });
    expect(result.current.items).toEqual(latest);
    await act(async () => mount.reject(forbidden()));

    expect(result.current.items).toEqual(latest);
    expect(result.current.staleAgeMs).toBeNull();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
    expect(onAccessDenied).not.toHaveBeenCalled();
  });

  // S-3 (b)
  it("買いたいの切り替えが失敗した後の取り直しが反映された後にマウント時の取得が 403 で届いても、一覧を消さない", async () => {
    const { result, mount, onAccessDenied } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);
    vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500"));

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    await act(async () => refetch.resolve(serverList));
    expect(result.current.items).toEqual(serverList);
    await act(async () => mount.reject(forbidden()));

    expect(result.current.items).toEqual(serverList);
    expect(result.current.staleAgeMs).toBeNull();
    expect(clearStockItemsPageCache).not.toHaveBeenCalled();
    expect(onAccessDenied).not.toHaveBeenCalled();
  });
});

// Issue #397: 古い一覧の表示中に変更 API が成功したら、応答をすぐ一覧に反映し
// （印は残す）、続く全件の取り直し R の失敗は変更の失敗にしない（design D1・D2）。
type StaleResult = ReturnType<typeof renderStaleWithMountPending>["result"];

type StaleMutationCase = {
  name: string;
  // 編集・画像の変更・削除の確認を開く。ハンドラとは別の act で済ませる。
  open?: (result: StaleResult) => void;
  succeed: () => void;
  fail: () => void;
  run: (result: StaleResult) => Promise<void>;
  // 変更 API の応答が items に反映されていること。
  expectReflected: (items: StockItem[]) => void;
  // 変更 API が失敗したときの mutationError。編集・作成はモーダルに投げる。
  failureMessage: string | null;
};

const staleMutationCases: StaleMutationCase[] = [
  {
    name: "handleToggleWantToBuy",
    succeed: () =>
      vi.mocked(updateStockItem).mockResolvedValueOnce(satoWantedResponse),
    fail: () =>
      vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    run: (result) => result.current.handleToggleWantToBuy(sato),
    expectReflected: (items) =>
      expect(byId(items, "3")).toEqual(satoWantedResponse),
    failureMessage: "買いたいの切り替えに失敗しました",
  },
  {
    name: "handleConfirmDelete",
    open: (result) => result.current.handleDelete(shoyu),
    succeed: () => vi.mocked(deleteStockItem).mockResolvedValueOnce(undefined),
    fail: () =>
      vi.mocked(deleteStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    run: (result) => result.current.handleConfirmDelete(),
    expectReflected: (items) => expect(byId(items, "1")).toBeUndefined(),
    failureMessage: "削除できませんでした",
  },
  {
    name: "handleImageSelect",
    open: (result) => result.current.handleOpenImageEdit(sato),
    succeed: () =>
      vi.mocked(updateStockItem).mockResolvedValueOnce(satoWithImage),
    fail: () =>
      vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    run: (result) => result.current.handleImageSelect("https://x/a.jpg"),
    expectReflected: (items) => expect(byId(items, "3")).toEqual(satoWithImage),
    failureMessage: "画像を変更できませんでした",
  },
  {
    name: "handleSave",
    open: (result) => result.current.handleOpenEdit(sato),
    succeed: () =>
      vi.mocked(updateStockItem).mockResolvedValueOnce(satoRenamed),
    fail: () =>
      vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    run: (result) => result.current.handleSave("上白糖", "調味料"),
    expectReflected: (items) => expect(byId(items, "3")).toEqual(satoRenamed),
    failureMessage: null,
  },
  {
    name: "handleCreate",
    succeed: () => vi.mocked(createStockItem).mockResolvedValueOnce(mirin),
    fail: () =>
      vi.mocked(createStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    run: (result) =>
      result.current.handleCreate("みりん", "調味料", false, null, null),
    expectReflected: (items) => expect(byId(items, "new")).toEqual(mirin),
    failureMessage: null,
  },
];

describe("古い一覧を表示中の変更 API の成功は、全件の取り直しが失敗しても成功として扱う", () => {
  async function renderStaleAndOpen(c: StaleMutationCase) {
    const rendered = renderStaleWithMountPending();
    const { result } = rendered;
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    if (c.open) {
      act(() => {
        c.open?.(result);
      });
    }
    return rendered;
  }

  // S-1
  it.each(staleMutationCases)(
    "S-1 $name: 取り直しが圏外で失敗しても、応答が一覧に残り、印も残り、失敗にしない",
    async (c) => {
      const { result } = await renderStaleAndOpen(c);
      c.succeed();
      vi.mocked(fetchStockItems).mockRejectedValueOnce(new Error("圏外"));

      await act(async () => {
        await expect(c.run(result)).resolves.toBeUndefined();
      });

      expect(fetchStockItems).toHaveBeenCalledTimes(2);
      c.expectReflected(result.current.items);
      expect(result.current.staleAgeMs).not.toBeNull();
      expect(result.current.mutationError).toBeNull();
    },
  );

  // S-2
  it.each(staleMutationCases)(
    "S-2 $name: 取り直しが届く前に、応答が一覧に反映され、印は残る",
    async (c) => {
      const { result } = await renderStaleAndOpen(c);
      c.succeed();
      const refetch = deferred<StockItem[]>();
      vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

      let running: Promise<void> | undefined;
      act(() => {
        running = c.run(result);
      });
      await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));

      c.expectReflected(result.current.items);
      expect(result.current.staleAgeMs).not.toBeNull();

      // 切り替えの保留中に反映される一覧は押した後の値で上書きされる（#413）ので、
      // 切り替えた商品を含めない一覧で置き換わりを確かめる。
      const latest = [miso];
      await act(async () => {
        refetch.resolve(latest);
        await running;
      });
      expect(result.current.items).toEqual(latest);
      expect(result.current.staleAgeMs).toBeNull();
    },
  );

  // S-4
  it.each(staleMutationCases)(
    "S-4 $name: 取り直しが 403 なら、変更の失敗にせず、保存済みの一覧を消して onAccessDenied(403) を呼ぶ",
    async (c) => {
      const { result, onAccessDenied } = await renderStaleAndOpen(c);
      c.succeed();
      vi.mocked(fetchStockItems).mockRejectedValueOnce(forbidden());

      await act(async () => {
        await expect(c.run(result)).resolves.toBeUndefined();
      });

      expect(result.current.items).toEqual([]);
      expect(result.current.staleAgeMs).toBeNull();
      expect(clearStockItemsPageCache).toHaveBeenCalledTimes(1);
      expect(onAccessDenied).toHaveBeenCalledTimes(1);
      expect(onAccessDenied).toHaveBeenCalledWith(403);
      expect(result.current.mutationError).toBeNull();
    },
  );

  // S-5
  it("S-5 削除の後の取り直しの保留中にマウント時の取得が届いたら反映して印を消し、その後の取り直しで置き換わる", async () => {
    const { result, mount } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    vi.mocked(deleteStockItem).mockResolvedValueOnce(undefined);
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

    act(() => {
      result.current.handleDelete(shoyu);
    });
    let running: Promise<void> | undefined;
    act(() => {
      running = result.current.handleConfirmDelete();
    });
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));

    const mountList = [shoyu, miso, sato];
    await act(async () => {
      mount.resolve(mountList);
    });
    expect(result.current.items).toEqual(mountList);
    expect(result.current.staleAgeMs).toBeNull();

    const latest = [miso, sato];
    await act(async () => {
      refetch.resolve(latest);
      await running;
    });
    expect(result.current.items).toEqual(latest);
  });

  // S-6
  it("S-6 削除の後の取り直しが反映された後にマウント時の取得が届いても、取り直しの一覧のまま", async () => {
    const { result, mount } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    vi.mocked(deleteStockItem).mockResolvedValueOnce(undefined);
    const latest = [miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(latest);

    act(() => {
      result.current.handleDelete(shoyu);
    });
    await act(async () => {
      await result.current.handleConfirmDelete();
    });
    expect(result.current.items).toEqual(latest);

    await act(async () => {
      mount.resolve([shoyu, miso, sato]);
    });
    expect(result.current.items).toEqual(latest);
    expect(result.current.staleAgeMs).toBeNull();
  });

  // 受け入れたずれ（design の Risks）: 変更より前に始めたマウント時の取得 A は、
  // 変更の後に届いても今までどおり反映し、印を消す。取り直しが圏外で失敗して
  // いれば、次の取得まで変更は画面から消える。
  it("作成の後の取り直しが圏外で失敗し、その後に変更前の状態を読んだマウント時の取得が届くと、その一覧を反映して印を消す", async () => {
    const { result, mount } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    vi.mocked(createStockItem).mockResolvedValueOnce(mirin);
    vi.mocked(fetchStockItems).mockRejectedValueOnce(new Error("圏外"));

    await act(async () => {
      await result.current.handleCreate("みりん", "調味料", false, null, null);
    });
    expect(byId(result.current.items, "new")).toEqual(mirin);

    const beforeMutation = [shoyu, miso, sato];
    await act(async () => {
      mount.resolve(beforeMutation);
    });
    expect(result.current.items).toEqual(beforeMutation);
    expect(result.current.staleAgeMs).toBeNull();
    expect(result.current.mutationError).toBeNull();
  });

  // S-8
  it.each(staleMutationCases)(
    "S-8 $name: 変更 API そのものの失敗は、これまでどおり操作の失敗として扱う",
    async (c) => {
      const { result } = await renderStaleAndOpen(c);
      c.fail();
      // 切り替えの失敗の後の取り直しは届かないまま
      vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));

      await act(async () => {
        const running = c.run(result);
        if (c.failureMessage === null) {
          await expect(running).rejects.toThrow("HTTP 500");
        } else {
          await expect(running).resolves.toBeUndefined();
        }
      });

      expect(result.current.items).toEqual(staleInitial);
      expect(result.current.staleAgeMs).not.toBeNull();
      expect(result.current.mutationError).toBe(c.failureMessage);
    },
  );
});

// Issue #379: 変更の失敗は一覧の取得の失敗（error）と分け、mutationError に
// 操作ごとの固定文言で入れる。変更の成功と dismissMutationError で消え、
// 一覧の取得の成功では消えない。
type Loaded = Awaited<ReturnType<typeof renderLoaded>>["result"];

type MutationCase = {
  name: string;
  message: string;
  fail: () => void;
  succeed: () => void;
  run: (result: Loaded) => Promise<void>;
};

const mutationCases: MutationCase[] = [
  {
    name: "handleToggleWantToBuy",
    message: "買いたいの切り替えに失敗しました",
    fail: () =>
      vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    succeed: () =>
      vi.mocked(updateStockItem).mockResolvedValueOnce({
        ...sato,
        wantToBuy: true,
        sortedAt: "2026-12-20T04:00:00Z",
      }),
    run: async (result) => {
      await act(async () => {
        await result.current.handleToggleWantToBuy(sato);
      });
    },
  },
  {
    name: "handleConfirmDelete",
    message: "削除できませんでした",
    fail: () =>
      vi.mocked(deleteStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    succeed: () => vi.mocked(deleteStockItem).mockResolvedValueOnce(undefined),
    run: async (result) => {
      act(() => {
        result.current.handleDelete(sato);
      });
      await act(async () => {
        await result.current.handleConfirmDelete();
      });
    },
  },
  {
    name: "handleImageSelect",
    message: "画像を変更できませんでした",
    fail: () =>
      vi.mocked(updateStockItem).mockRejectedValueOnce(new Error("HTTP 500")),
    succeed: () =>
      vi
        .mocked(updateStockItem)
        .mockResolvedValueOnce({ ...sato, imageUrl: "https://x/a.jpg" }),
    run: async (result) => {
      act(() => {
        result.current.handleOpenImageEdit(sato);
      });
      await act(async () => {
        await result.current.handleImageSelect("https://x/a.jpg");
      });
    },
  },
  {
    name: "handleRenameGroup",
    message: "グループ名を変更できませんでした",
    fail: () =>
      vi.mocked(updateGroupName).mockRejectedValueOnce(new Error("HTTP 500")),
    succeed: () => vi.mocked(updateGroupName).mockResolvedValueOnce(undefined),
    run: async (result) => {
      await act(async () => {
        await result.current.handleRenameGroup("group-1", "新しい名前");
      });
    },
  },
  {
    name: "handleCreateNewGroup",
    message: "グループを作成できませんでした",
    fail: () =>
      vi.mocked(createGroup).mockRejectedValueOnce(new Error("HTTP 500")),
    succeed: () =>
      vi.mocked(createGroup).mockResolvedValueOnce({
        id: "group-2",
        name: "新しいグループ",
        createdAt: "2026-12-20T00:00:00Z",
      }),
    run: async (result) => {
      await act(async () => {
        await result.current.handleCreateNewGroup("新しいグループ");
      });
    },
  },
];

describe("変更の失敗は mutationError に操作ごとの文言で入り、error は変えない", () => {
  it("読み込み直後は mutationError が null", async () => {
    const { result } = await renderLoaded();
    expect(result.current.mutationError).toBeNull();
  });

  it.each(mutationCases)(
    "$name: 失敗すると mutationError に「$message」が入り、error は null のまま、一覧は残る",
    async ({ message, fail, run }) => {
      const { result } = await renderLoaded();
      fail();

      await run(result);

      expect(result.current.mutationError).toBe(message);
      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual(serverList);
    },
  );

  it.each(mutationCases)(
    "$name: 失敗のあとに同じ操作が成功すると mutationError が消える",
    async ({ message, fail, succeed, run }) => {
      const { result } = await renderLoaded();
      fail();
      await run(result);
      expect(result.current.mutationError).toBe(message);

      succeed();
      await run(result);

      expect(result.current.mutationError).toBeNull();
    },
  );

  it("別の操作の成功でも mutationError が消える（削除の失敗のあとに買いたいの切り替えが成功）", async () => {
    const [toggle, remove] = mutationCases;
    const { result } = await renderLoaded();
    remove.fail();
    await remove.run(result);
    expect(result.current.mutationError).toBe("削除できませんでした");

    toggle.succeed();
    await toggle.run(result);

    expect(result.current.mutationError).toBeNull();
  });

  it("dismissMutationError で mutationError が消える", async () => {
    const [toggle] = mutationCases;
    const { result } = await renderLoaded();
    toggle.fail();
    await toggle.run(result);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );

    act(() => {
      result.current.dismissMutationError();
    });

    expect(result.current.mutationError).toBeNull();
    expect(result.current.items).toEqual(serverList);
  });

  it("グループを切り替えると mutationError が消える", async () => {
    const [toggle] = mutationCases;
    const group2List = [item("g2", "米", "2026-12-20T00:00:00Z")];
    vi.mocked(fetchStockItems).mockImplementation(async (_token, groupId) =>
      groupId === "group-2" ? group2List : serverList,
    );
    const { result, rerender } = renderHook(
      ({ groupId }: { groupId: string }) =>
        useStockItems("test-token", groupId, vi.fn(), true, null),
      { initialProps: { groupId: "group-1" } },
    );
    await waitFor(() => expect(result.current.items).toEqual(serverList));
    toggle.fail();
    await toggle.run(result);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );

    rerender({ groupId: "group-2" });
    await waitFor(() => expect(result.current.items).toEqual(group2List));

    expect(result.current.mutationError).toBeNull();
  });

  it("Realtime の通知で一覧を取り直して成功しても、mutationError は消えない", async () => {
    const [toggle] = mutationCases;
    const { result } = await renderLoaded();
    toggle.fail();
    await toggle.run(result);
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );

    const shoyuRenamed = { ...shoyu, name: "濃口醤油" };
    vi.mocked(fetchStockItems).mockResolvedValue([shoyuRenamed, miso, sato]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(result.current.items).toEqual([shoyuRenamed, miso, sato]),
    );
    // 読み込み・切り替えの失敗のあとの取り直し（#338）・Realtime の再取得
    expect(fetchStockItems).toHaveBeenCalledTimes(3);

    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.error).toBeNull();
  });
});

// Issue #408: 「買いたい」の PATCH が終わるまで、その商品を pendingToggleIds に
// 入れる。画面はこの集合でトグルと削除を無効にし、DELETE が PATCH より先に
// サーバーに届いて 409 になるのと、2 つの PATCH の応答が逆順に届くのを防ぐ。
describe("買いたいの切り替えの保留中は、その商品を pendingToggleIds に入れる", () => {
  it("保留中は集合に入り、成功すると外れて応答の商品に置き換わる", async () => {
    const { result } = await renderLoaded();
    const pending = deferred<StockItem>();
    vi.mocked(updateStockItem).mockReturnValue(pending.promise);

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    expect(result.current.pendingToggleIds.has("3")).toBe(true);
    expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
      true,
    );

    const updated = {
      ...sato,
      wantToBuy: true,
      sortedAt: "2026-12-20T05:00:00Z",
    };
    await act(async () => {
      pending.resolve(updated);
      await togglePromise;
    });

    expect(result.current.pendingToggleIds.size).toBe(0);
    expect(result.current.items.find((i) => i.id === "3")).toEqual(updated);
  });

  it("失敗すると、取り直しの完了を待たずに外れる", async () => {
    const { result } = await renderLoaded();
    const refetch = deferred<StockItem[]>();
    vi.mocked(updateStockItem).mockRejectedValue(new Error("更新に失敗"));
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });

    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
      false,
    );
    expect(result.current.mutationError).toBe(
      "買いたいの切り替えに失敗しました",
    );
    expect(result.current.pendingToggleIds.size).toBe(0);

    await act(async () => {
      refetch.resolve(serverList);
    });
    expect(result.current.pendingToggleIds.size).toBe(0);
  });

  it("古い一覧の表示中の成功は、全件の取り直しが終わるまで保留が続く", async () => {
    vi.mocked(fetchStockItems).mockReturnValueOnce(new Promise(() => {}));
    const renderedAt = Date.now() - 5 * 60_000;
    const { result } = renderHook(() =>
      useStockItems("test-token", "group-1", vi.fn(), true, serverList, {
        renderedAt,
      }),
    );
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());

    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);
    vi.mocked(updateStockItem).mockResolvedValue({ ...sato, wantToBuy: true });

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));
    expect(result.current.pendingToggleIds.has("3")).toBe(true);

    await act(async () => {
      refetch.resolve(serverList);
      await togglePromise;
    });
    expect(result.current.pendingToggleIds.size).toBe(0);
  });

  describe("保留中の再呼び出し", () => {
    it("(a) 再描画のあとの 2 回目は PATCH せず、値も戻さない", async () => {
      const { result } = await renderLoaded();
      const pending = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(pending.promise);

      let first: Promise<void> | undefined;
      act(() => {
        first = result.current.handleToggleWantToBuy(sato);
      });
      await act(async () => {
        await result.current.handleToggleWantToBuy(sato);
      });

      expect(updateStockItem).toHaveBeenCalledTimes(1);
      expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
        true,
      );

      await act(async () => {
        pending.resolve({ ...sato, wantToBuy: true });
        await first;
      });
    });

    it("(b) 同じ act の中の連続 2 回も、PATCH は 1 回だけ", async () => {
      const { result } = await renderLoaded();
      const pending = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(pending.promise);
      const handle = result.current.handleToggleWantToBuy;

      let first: Promise<void> | undefined;
      await act(async () => {
        first = handle(sato);
        await handle(sato);
      });

      expect(updateStockItem).toHaveBeenCalledTimes(1);
      expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
        true,
      );

      await act(async () => {
        pending.resolve({ ...sato, wantToBuy: true });
        await first;
      });
    });

    it("(c) 完了したあとの呼び出しは、再び PATCH する", async () => {
      const { result } = await renderLoaded();
      vi.mocked(updateStockItem).mockResolvedValueOnce({
        ...sato,
        wantToBuy: true,
      });
      await act(async () => {
        await result.current.handleToggleWantToBuy(sato);
      });
      vi.mocked(updateStockItem).mockResolvedValueOnce(sato);

      await act(async () => {
        await result.current.handleToggleWantToBuy({
          ...sato,
          wantToBuy: true,
        });
      });

      expect(updateStockItem).toHaveBeenCalledTimes(2);
      expect(updateStockItem).toHaveBeenLastCalledWith(
        "3",
        { wantToBuy: false },
        "test-token",
        "group-1",
      );
    });
  });

  it.each([
    {
      order: "醤油を resolve → 砂糖を reject",
      first: "shoyu",
      remaining: ["3"],
    },
    {
      order: "砂糖を reject → 醤油を resolve",
      first: "sato",
      remaining: ["1"],
    },
  ])(
    "2 つの商品の保留が重なっても、片方の完了でもう片方は外れない（$order）",
    async ({ first, remaining }) => {
      const { result } = await renderLoaded();
      const shoyuPatch = deferred<StockItem>();
      const satoPatch = deferred<StockItem>();
      vi.mocked(updateStockItem)
        .mockReturnValueOnce(shoyuPatch.promise)
        .mockReturnValueOnce(satoPatch.promise);

      let shoyuToggle: Promise<void> | undefined;
      let satoToggle: Promise<void> | undefined;
      act(() => {
        shoyuToggle = result.current.handleToggleWantToBuy(shoyu);
      });
      act(() => {
        satoToggle = result.current.handleToggleWantToBuy(sato);
      });
      expect([...result.current.pendingToggleIds].sort()).toEqual(["1", "3"]);

      const shoyuUpdated = { ...shoyu, wantToBuy: true };
      // 失敗後の取り直しは、サーバーの確定した値を返す
      vi.mocked(fetchStockItems).mockResolvedValue([shoyuUpdated, miso, sato]);
      const finishShoyu = async () => {
        shoyuPatch.resolve(shoyuUpdated);
        await shoyuToggle;
      };
      const finishSato = async () => {
        satoPatch.reject(new Error("更新に失敗"));
        await satoToggle;
      };
      await act(first === "shoyu" ? finishShoyu : finishSato);
      expect([...result.current.pendingToggleIds]).toEqual(remaining);

      await act(first === "shoyu" ? finishSato : finishShoyu);
      expect(result.current.pendingToggleIds.size).toBe(0);
      expect(result.current.items.find((i) => i.id === "1")).toEqual(
        shoyuUpdated,
      );
      expect(result.current.items.find((i) => i.id === "3")?.wantToBuy).toBe(
        false,
      );
    },
  );

  it.each([{ outcome: "resolve" }, { outcome: "reject" }])(
    "保留中にアンマウントしても、$outcome で例外もエラー出力も出ない",
    async ({ outcome }) => {
      const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
      const { result, unmount } = await renderLoaded();
      const pending = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(pending.promise);

      let togglePromise: Promise<void> | undefined;
      act(() => {
        togglePromise = result.current.handleToggleWantToBuy(sato);
      });
      unmount();
      if (outcome === "resolve") pending.resolve({ ...sato, wantToBuy: true });
      else pending.reject(new Error("更新に失敗"));

      await expect(togglePromise).resolves.toBeUndefined();
      expect(errorSpy).not.toHaveBeenCalled();
    },
  );
});

// Issue #413: 買いたいの切り替えの PATCH の保留中に取り直した一覧は、押した商品の
// wantToBuy だけを押した後の値にする。他の商品・他のフィールド・並びは取り直した
// 一覧のまま。
describe("買いたいの切り替えの保留中に取り直した一覧は、その商品の wantToBuy だけを押した後の値にする", () => {
  const misoWanted = { ...miso, wantToBuy: true };
  const baseList = [shoyu, misoWanted, sato];
  const FIVE_MINUTES = 5 * 60_000;
  function renderStale() {
    const mount = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(mount.promise);
    const renderedAt = Date.now() - FIVE_MINUTES;
    const rendered = renderHook(() =>
      useStockItems("test-token", "group-1", vi.fn(), true, staleInitial, {
        renderedAt,
      }),
    );
    return { ...rendered, mount };
  }

  function wantOf(items: StockItem[], id: string) {
    return items.find((i) => i.id === id)?.wantToBuy;
  }

  // S-1
  it.each([
    {
      name: "(a) 砂糖 false → true。砂糖の名前と醤油の名前が変わった一覧",
      target: sato,
      refetched: [
        { ...shoyu, name: "濃口醤油" },
        misoWanted,
        { ...sato, name: "上白糖" },
      ],
      expected: [
        { ...shoyu, name: "濃口醤油" },
        misoWanted,
        { ...sato, name: "上白糖", wantToBuy: true },
      ],
      updated: { ...sato, wantToBuy: true, sortedAt: "2026-12-20T05:00:00Z" },
      confirmed: [
        {
          ...sato,
          name: "上白糖",
          wantToBuy: true,
          sortedAt: "2026-12-20T05:00:00Z",
        },
        { ...shoyu, name: "濃口醤油" },
        misoWanted,
      ],
    },
    {
      name: "(b) 味噌 true → false。味噌のカテゴリと醤油の名前が変わった一覧",
      target: misoWanted,
      refetched: [
        { ...shoyu, name: "濃口醤油" },
        { ...misoWanted, category: "乾物" },
        sato,
      ],
      expected: [
        { ...shoyu, name: "濃口醤油" },
        { ...misoWanted, category: "乾物", wantToBuy: false },
        sato,
      ],
      updated: { ...misoWanted, wantToBuy: false },
      confirmed: [
        { ...shoyu, name: "濃口醤油" },
        { ...misoWanted, category: "乾物", wantToBuy: false },
        sato,
      ],
    },
    {
      name: "(c) 砂糖 false → true。取り直した一覧の砂糖はすでに true",
      target: sato,
      refetched: [
        { ...shoyu, name: "濃口醤油" },
        {
          ...sato,
          wantToBuy: true,
          sortedAt: "2026-12-20T06:00:00Z",
        },
        misoWanted,
      ],
      expected: [
        { ...shoyu, name: "濃口醤油" },
        {
          ...sato,
          wantToBuy: true,
          sortedAt: "2026-12-20T06:00:00Z",
        },
        misoWanted,
      ],
      updated: { ...sato, wantToBuy: true, sortedAt: "2026-12-20T05:00:00Z" },
      // 06:00 の書き込みは PATCH（05:00）より後にコミットされている
      confirmed: [
        { ...shoyu, name: "濃口醤油" },
        {
          ...sato,
          wantToBuy: true,
          sortedAt: "2026-12-20T06:00:00Z",
        },
        misoWanted,
      ],
    },
  ])(
    "S-1 $name",
    async ({ target, refetched, expected, updated, confirmed }) => {
      const { result } = await renderLoaded(baseList);
      const pending = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(pending.promise);

      let togglePromise: Promise<void> | undefined;
      act(() => {
        togglePromise = result.current.handleToggleWantToBuy(target);
      });

      vi.mocked(fetchStockItems).mockResolvedValue(refetched);
      await act(async () => {
        triggerRealtime();
      });
      await waitFor(() =>
        expect(result.current.items.find((i) => i.id === "1")?.name).toBe(
          "濃口醤油",
        ),
      );

      expect(result.current.items).toEqual(expected);
      expect(result.current.pendingToggleIds.has(target.id)).toBe(true);

      // 保留中に取得が反映されたので、PATCH の成功のあとに取り直す（#415）。
      // 取り直しは PATCH のコミット後のサーバーの値を返す。
      vi.mocked(fetchStockItems).mockResolvedValue(confirmed);
      await act(async () => {
        pending.resolve(updated);
        await togglePromise;
      });
      await waitFor(() => expect(result.current.items).toEqual(confirmed));
    },
  );

  // S-2
  it.each([{ outcome: "(a) PATCH が成功" }, { outcome: "(b) PATCH が失敗" }])(
    "S-2 保留中に商品が削除されたら一覧から消え、$outcome しても戻らない",
    async ({ outcome }) => {
      const { result } = await renderLoaded(baseList);
      const pending = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(pending.promise);

      let togglePromise: Promise<void> | undefined;
      act(() => {
        togglePromise = result.current.handleToggleWantToBuy(sato);
      });

      const withoutSato = [shoyu, misoWanted];
      vi.mocked(fetchStockItems).mockResolvedValue(withoutSato);
      await act(async () => {
        triggerRealtime();
      });
      await waitFor(() => expect(result.current.items).toEqual(withoutSato));
      expect(result.current.pendingToggleIds.has("3")).toBe(true);

      await act(async () => {
        if (outcome.startsWith("(a)")) {
          pending.resolve({ ...sato, wantToBuy: true });
        } else {
          pending.reject(new Error("更新に失敗"));
        }
        await togglePromise;
      });
      await act(async () => {});

      expect(result.current.items).toEqual(withoutSato);
    },
  );

  // S-3
  it.each([
    { order: "(a) 砂糖を reject → 取り直しを resolve → 醤油を resolve" },
    { order: "(b) 砂糖を reject → 醤油を resolve → 取り直しを resolve" },
  ])(
    "S-3 2 つの保留が重なり片方が失敗しても、残る方は押した後の値を保つ $order",
    async ({ order }) => {
      const { result } = await renderLoaded(serverList);
      const shoyuPatch = deferred<StockItem>();
      const satoPatch = deferred<StockItem>();
      vi.mocked(updateStockItem)
        .mockReturnValueOnce(shoyuPatch.promise)
        .mockReturnValueOnce(satoPatch.promise);

      let shoyuToggle: Promise<void> | undefined;
      let satoToggle: Promise<void> | undefined;
      act(() => {
        shoyuToggle = result.current.handleToggleWantToBuy(shoyu);
      });
      act(() => {
        satoToggle = result.current.handleToggleWantToBuy(sato);
      });

      const shoyuUpdated = {
        ...shoyu,
        wantToBuy: true,
        sortedAt: "2026-12-20T05:00:00Z",
      };
      // applyLocal がもう 1 回取り直す場合の確定した一覧
      vi.mocked(fetchStockItems).mockResolvedValue([shoyuUpdated, miso, sato]);
      const refetch = deferred<StockItem[]>();
      vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

      await act(async () => {
        satoPatch.reject(new Error("更新に失敗"));
        await satoToggle;
      });
      expect(fetchStockItems).toHaveBeenCalledTimes(2);

      if (order.startsWith("(a)")) {
        await act(async () => {
          refetch.resolve(serverList);
        });
        expect(wantOf(result.current.items, "1")).toBe(true);
        expect(wantOf(result.current.items, "3")).toBe(false);
        await act(async () => {
          shoyuPatch.resolve(shoyuUpdated);
          await shoyuToggle;
        });
        expect(result.current.items.find((i) => i.id === "1")).toEqual(
          shoyuUpdated,
        );
      } else {
        await act(async () => {
          shoyuPatch.resolve(shoyuUpdated);
          await shoyuToggle;
        });
        await act(async () => {
          refetch.resolve(serverList);
        });
        expect(result.current.items.find((i) => i.id === "1")).toEqual(
          shoyuUpdated,
        );
        expect(wantOf(result.current.items, "3")).toBe(false);
      }
      expect(result.current.pendingToggleIds.size).toBe(0);
    },
  );

  // S-4
  it("S-4 (a) PATCH の成功を反映したあとの取り直しは、そのまま反映する", async () => {
    const { result } = await renderLoaded(serverList);
    vi.mocked(updateStockItem).mockResolvedValue({
      ...sato,
      wantToBuy: true,
      sortedAt: "2026-12-20T05:00:00Z",
    });
    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });
    expect(wantOf(result.current.items, "3")).toBe(true);

    vi.mocked(fetchStockItems).mockResolvedValue(serverList);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(wantOf(result.current.items, "3")).toBe(false));
  });

  it("S-4 (b) PATCH の失敗を反映したあとの取り直しは、そのまま反映する", async () => {
    const { result } = await renderLoaded(serverList);
    vi.mocked(updateStockItem).mockRejectedValue(new Error("更新に失敗"));
    const refetch = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(refetch.promise);

    await act(async () => {
      await result.current.handleToggleWantToBuy(sato);
    });
    await act(async () => {
      refetch.resolve(serverList);
    });
    expect(wantOf(result.current.items, "3")).toBe(false);

    const satoWanted = { ...sato, wantToBuy: true };
    vi.mocked(fetchStockItems).mockResolvedValue([shoyu, miso, satoWanted]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(wantOf(result.current.items, "3")).toBe(true));
  });

  // S-5
  it("S-5 古い一覧の表示中、マウント時の取得が保留中に届いても押した後の値を保つ", async () => {
    const { result, mount } = renderStale();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    const pending = deferred<StockItem>();
    vi.mocked(updateStockItem).mockReturnValue(pending.promise);

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    await act(async () => {
      mount.resolve([{ ...shoyu, name: "濃口醤油" }, sato]);
    });

    expect(result.current.staleAgeMs).toBeNull();
    expect(result.current.items.find((i) => i.id === "1")?.name).toBe(
      "濃口醤油",
    );
    expect(wantOf(result.current.items, "3")).toBe(true);

    vi.mocked(fetchStockItems).mockResolvedValue([shoyu, sato]);
    await act(async () => {
      pending.resolve({ ...sato, wantToBuy: true });
      await togglePromise;
    });
  });

  // S-7
  it.each([
    { early: "(a) マウント時の取得" },
    { early: "(b) 保留中に始まった Realtime の取り直し" },
  ])(
    "S-7 古い一覧の表示中の成功で、全件の取り直しより前に始まった取得が先に届いても押した後の値を保つ $early",
    async ({ early }) => {
      const { result, mount } = renderStale();
      await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
      const patch = deferred<StockItem>();
      vi.mocked(updateStockItem).mockReturnValue(patch.promise);
      const realtimeFetch = deferred<StockItem[]>();
      const fullFetch = deferred<StockItem[]>();

      let togglePromise: Promise<void> | undefined;
      act(() => {
        togglePromise = result.current.handleToggleWantToBuy(sato);
      });
      if (early.startsWith("(b)")) {
        vi.mocked(fetchStockItems).mockReturnValueOnce(realtimeFetch.promise);
        await act(async () => {
          triggerRealtime();
        });
      }
      vi.mocked(fetchStockItems).mockReturnValueOnce(fullFetch.promise);
      const callsBefore = vi.mocked(fetchStockItems).mock.calls.length;

      const satoUpdated = {
        ...sato,
        wantToBuy: true,
        sortedAt: "2026-12-20T06:00:00Z",
      };
      await act(async () => {
        patch.resolve(satoUpdated);
      });
      await waitFor(() =>
        expect(fetchStockItems).toHaveBeenCalledTimes(callsBefore + 1),
      );

      const staleSnapshot = [{ ...shoyu, name: "濃口醤油" }, sato];
      await act(async () => {
        (early.startsWith("(a)") ? mount : realtimeFetch).resolve(
          staleSnapshot,
        );
      });
      expect(result.current.items.find((i) => i.id === "1")?.name).toBe(
        "濃口醤油",
      );
      expect(wantOf(result.current.items, "3")).toBe(true);
      expect(result.current.pendingToggleIds.has("3")).toBe(true);

      const confirmed = [satoUpdated, { ...shoyu, name: "濃口醤油" }];
      await act(async () => {
        fullFetch.resolve(confirmed);
        await togglePromise;
      });
      expect(result.current.items).toEqual(confirmed);
      expect(result.current.pendingToggleIds.size).toBe(0);

      vi.mocked(fetchStockItems).mockResolvedValue([
        { ...shoyu, name: "濃口醤油" },
        sato,
      ]);
      await act(async () => {
        triggerRealtime();
      });
      await waitFor(() =>
        expect(wantOf(result.current.items, "3")).toBe(false),
      );
    },
  );
});

describe("買いたいの切り替えの保留中に同じ商品の編集・画像の変更が成功しても、wantToBuy は押した後の値を保つ", () => {
  // S-1
  it.each([
    {
      name: "(a) 編集を保存",
      response: { ...sato, name: "上白糖" },
      open: (r: ReturnType<typeof useStockItems>) => r.handleOpenEdit(sato),
      run: (r: ReturnType<typeof useStockItems>) =>
        r.handleSave("上白糖", "調味料"),
    },
    {
      name: "(b) 画像を変更",
      response: { ...sato, imageUrl: "https://example.com/s.jpg" },
      open: (r: ReturnType<typeof useStockItems>) =>
        r.handleOpenImageEdit(sato),
      run: (r: ReturnType<typeof useStockItems>) =>
        r.handleImageSelect("https://example.com/s.jpg"),
    },
  ])("S-1 $name", async ({ response, open, run }) => {
    const { result } = await renderLoaded();
    const toggle = deferred<StockItem>();
    vi.mocked(updateStockItem)
      .mockReturnValueOnce(toggle.promise)
      .mockResolvedValueOnce(response);

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    act(() => {
      open(result.current);
    });
    await act(async () => {
      await run(result.current);
    });

    expect(byId(result.current.items, "3")).toEqual({
      ...response,
      wantToBuy: true,
    });
    expect(result.current.pendingToggleIds.has("3")).toBe(true);

    const updated = {
      ...response,
      wantToBuy: true,
      sortedAt: "2026-12-20T05:00:00Z",
    };
    await act(async () => {
      toggle.resolve(updated);
      await togglePromise;
    });
    expect(byId(result.current.items, "3")).toEqual(updated);
  });

  // S-2
  it("S-2 編集の成功のあとトグルが失敗すると、wantToBuy は押す前に戻り、名前は残る", async () => {
    const { result } = await renderLoaded();
    const toggle = deferred<StockItem>();
    vi.mocked(updateStockItem)
      .mockReturnValueOnce(toggle.promise)
      .mockResolvedValueOnce({ ...sato, name: "上白糖" });

    let togglePromise: Promise<void> | undefined;
    act(() => {
      togglePromise = result.current.handleToggleWantToBuy(sato);
    });
    act(() => {
      result.current.handleOpenEdit(sato);
    });
    await act(async () => {
      await result.current.handleSave("上白糖", "調味料");
    });

    // #338 の取り直しは保留させ、書き戻した直後の一覧を見る
    vi.mocked(fetchStockItems).mockReturnValue(new Promise(() => {}));
    await act(async () => {
      toggle.reject(new Error("HTTP 500"));
      await togglePromise;
    });
    expect(byId(result.current.items, "3")).toEqual({
      ...sato,
      name: "上白糖",
      wantToBuy: false,
    });
  });

  // S-3
  it("S-3 保留中に他の商品の編集が成功しても、その商品は応答のまま反映される", async () => {
    const { result } = await renderLoaded();
    const toggle = deferred<StockItem>();
    const renamed = { ...shoyu, name: "濃口醤油" };
    vi.mocked(updateStockItem)
      .mockReturnValueOnce(toggle.promise)
      .mockResolvedValueOnce(renamed);

    act(() => {
      void result.current.handleToggleWantToBuy(sato);
    });
    act(() => {
      result.current.handleOpenEdit(shoyu);
    });
    await act(async () => {
      await result.current.handleSave("濃口醤油", "調味料");
    });

    expect(byId(result.current.items, "1")).toEqual(renamed);
    expect(byId(result.current.items, "3")?.wantToBuy).toBe(true);
  });
});

// Issue #415: 変更の応答を待つ間に取得が反映されていたら、応答で書き換えたあとに
// 一覧を取り直す（design D1）。応答の行は自分の書き込みの時点の行で、その取得が
// 運んだより新しい書き込みを消しうるため。自分の変更の反映は数えない（D2）。
describe("応答を待つ間に取得が反映されていたら、応答で書き換えたあとに取り直す", () => {
  type Hook = ReturnType<typeof useStockItems>;
  type OverlapCase = {
    name: string;
    // 変更 API を保留にし、応答を返す関数を返す
    hold: () => () => void;
    open?: (r: Hook) => void;
    run: (r: Hook) => Promise<void>;
    // 他の端末の変更を含む、通知の取得 F の一覧
    fetched: StockItem[];
    // 他の端末の変更と自分の変更の両方を含む、取り直し R の一覧
    refetched: StockItem[];
    // R が来ないときの、F の一覧に応答を反映した一覧
    responded: StockItem[];
    changedId: string;
    changedName: string;
  };

  const satoRecategorized = { ...sato, category: "甘味料" };
  const mirinRenamed = { ...mirin, name: "本みりん" };
  const mirinImage = "https://x/m.jpg";
  const mirinWithImage = { ...mirin, imageUrl: mirinImage };

  function holdUpdate(response: StockItem) {
    const d = deferred<StockItem>();
    vi.mocked(updateStockItem).mockReturnValueOnce(d.promise);
    return () => d.resolve(response);
  }

  function holdCreate() {
    const d = deferred<StockItem>();
    vi.mocked(createStockItem).mockReturnValueOnce(d.promise);
    return () => d.resolve(mirin);
  }

  const saveCase: OverlapCase = {
    name: "保存（砂糖）",
    hold: () => holdUpdate(satoRecategorized),
    open: (r) => r.handleOpenEdit(sato),
    run: (r) => r.handleSave("砂糖", "甘味料"),
    fetched: [shoyu, miso, satoRenamed],
    refetched: [shoyu, miso, { ...satoRenamed, category: "甘味料" }],
    responded: [shoyu, miso, satoRecategorized],
    changedId: "3",
    changedName: "上白糖",
  };
  const toggleCase: OverlapCase = {
    name: "買いたいの切り替え（砂糖）",
    hold: () => holdUpdate(satoWantedResponse),
    run: (r) => r.handleToggleWantToBuy(sato),
    fetched: [shoyu, miso, satoRenamed],
    refetched: [{ ...satoWantedResponse, name: "上白糖" }, shoyu, miso],
    responded: [satoWantedResponse, shoyu, miso],
    changedId: "3",
    changedName: "上白糖",
  };
  const overlapCases: OverlapCase[] = [
    saveCase,
    {
      name: "画像の変更（砂糖）",
      hold: () => holdUpdate(satoWithImage),
      open: (r) => r.handleOpenImageEdit(sato),
      run: (r) => r.handleImageSelect("https://x/a.jpg"),
      fetched: [shoyu, miso, satoRenamed],
      refetched: [shoyu, miso, { ...satoRenamed, imageUrl: "https://x/a.jpg" }],
      responded: [shoyu, miso, satoWithImage],
      changedId: "3",
      changedName: "上白糖",
    },
    toggleCase,
    {
      name: "作成（みりん）",
      hold: holdCreate,
      run: (r) => r.handleCreate("みりん", "調味料", false, null, null),
      fetched: [mirinRenamed, shoyu, miso, sato],
      refetched: [mirinRenamed, shoyu, miso, sato],
      responded: [mirin, shoyu, miso, sato],
      changedId: "new",
      changedName: "本みりん",
    },
    {
      name: "画像ありの作成（みりん）",
      hold: () => {
        vi.mocked(updateStockItem).mockResolvedValueOnce(mirinWithImage);
        return holdCreate();
      },
      run: (r) => r.handleCreate("みりん", "調味料", false, mirinImage, null),
      fetched: [mirinRenamed, shoyu, miso, sato],
      refetched: [{ ...mirinRenamed, imageUrl: mirinImage }, shoyu, miso, sato],
      responded: [mirinWithImage, shoyu, miso, sato],
      changedId: "new",
      changedName: "本みりん",
    },
  ];

  // 変更 API を保留にして送り、F を他の端末の変更を含む一覧で反映させる。
  // R の結果は呼び出し側が F のあとに積む。
  async function sendThenApplyFetch(
    c: OverlapCase,
    refetch: () => void,
  ): Promise<{
    result: { current: Hook };
    respond: () => void;
    handler: Promise<void> | undefined;
  }> {
    const { result } = await renderLoaded();
    const respond = c.hold();
    if (c.open) {
      const open = c.open;
      act(() => {
        open(result.current);
      });
    }
    let handler: Promise<void> | undefined;
    act(() => {
      handler = c.run(result.current);
    });
    vi.mocked(fetchStockItems).mockResolvedValueOnce(c.fetched);
    refetch();
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(byId(result.current.items, c.changedId)?.name).toBe(c.changedName),
    );
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    return { result, respond, handler };
  }

  // A-1
  it.each(overlapCases)(
    "A-1 $name: 応答を待つ間に F が反映されたら R を取り、R の一覧になる",
    async (c) => {
      const { result, respond, handler } = await sendThenApplyFetch(c, () =>
        vi.mocked(fetchStockItems).mockResolvedValueOnce(c.refetched),
      );

      await act(async () => {
        respond();
        await handler;
      });

      await waitFor(() => expect(result.current.items).toEqual(c.refetched));
      expect(fetchStockItems).toHaveBeenCalledTimes(3);
      expect(fetchStockItems).toHaveBeenLastCalledWith("test-token", "group-1");
      expect(result.current.mutationError).toBeNull();
    },
  );

  // A-2
  it("A-2 削除（味噌）: 応答を待つ間に F が反映されたら R を取り、R の一覧になる", async () => {
    const { result } = await renderLoaded();
    const d = deferred<void>();
    vi.mocked(deleteStockItem).mockReturnValueOnce(d.promise);
    act(() => {
      result.current.handleDelete(miso);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleConfirmDelete();
    });

    const shoyuRenamed = { ...shoyu, name: "濃口醤油" };
    const refetched = [shoyuRenamed, sato];
    vi.mocked(fetchStockItems)
      .mockResolvedValueOnce([shoyuRenamed, miso, sato])
      .mockResolvedValueOnce(refetched);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(byId(result.current.items, "1")?.name).toBe("濃口醤油"),
    );

    await act(async () => {
      d.resolve();
      await handler;
    });

    await waitFor(() => expect(result.current.items).toEqual(refetched));
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
    expect(fetchStockItems).toHaveBeenLastCalledWith("test-token", "group-1");
    expect(result.current.mutationError).toBeNull();
  });

  // A-3
  it("A-3 古い一覧の表示中に保存を送り、応答までにマウント時の取得が反映されたら R を取る", async () => {
    const { result, mount } = renderStaleWithMountPending();
    await waitFor(() => expect(result.current.staleAgeMs).not.toBeNull());
    const respond = holdUpdate(satoRecategorized);
    act(() => {
      result.current.handleOpenEdit(sato);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleSave("砂糖", "甘味料");
    });

    await act(async () => {
      mount.resolve([shoyu, satoRenamed]);
    });
    expect(result.current.staleAgeMs).toBeNull();
    expect(byId(result.current.items, "3")?.name).toBe("上白糖");

    const refetched = [shoyu, { ...satoRenamed, category: "甘味料" }];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(refetched);
    await act(async () => {
      respond();
      await handler;
    });

    await waitFor(() => expect(result.current.items).toEqual(refetched));
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
    expect(fetchStockItems).toHaveBeenLastCalledWith("test-token", "group-1");
    expect(result.current.staleAgeMs).toBeNull();
  });

  // B-1
  it("B-1 作成の応答を待つ間に、他の端末が消したあとの一覧が反映されたら、作成した商品は戻らない", async () => {
    const { result } = await renderLoaded();
    const respond = holdCreate();
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleCreate(
        "みりん",
        "調味料",
        false,
        null,
        null,
      );
    });

    // F も R も、作成のあとに他の端末が消したので、みりんを含まない
    vi.mocked(fetchStockItems)
      .mockResolvedValueOnce(serverList)
      .mockResolvedValueOnce(serverList);
    await act(async () => {
      triggerRealtime();
    });
    expect(fetchStockItems).toHaveBeenCalledTimes(2);

    await act(async () => {
      respond();
      await handler;
    });

    await waitFor(() => expect(result.current.items).toEqual(serverList));
    expect(byId(result.current.items, "new")).toBeUndefined();
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  // D-1
  it.each([
    { order: "(a) 醤油と砂糖の切り替えを続けて押し、醤油、砂糖の順に成功" },
    {
      order:
        "(b) 砂糖の切り替えの保留中に醤油の保存が成功し、そのあと砂糖の切り替えが成功",
    },
  ])(
    "D-1 自分の変更どうしが重なっても、取得が反映されていなければ取り直さない $order",
    async ({ order }) => {
      const { result } = await renderLoaded();
      const satoToggled = satoWantedResponse;
      const satoToggle = deferred<StockItem>();
      let shoyuResult: StockItem;

      if (order.startsWith("(a)")) {
        const shoyuToggle = deferred<StockItem>();
        vi.mocked(updateStockItem)
          .mockReturnValueOnce(shoyuToggle.promise)
          .mockReturnValueOnce(satoToggle.promise);
        let shoyuPromise: Promise<void> | undefined;
        let satoPromise: Promise<void> | undefined;
        act(() => {
          shoyuPromise = result.current.handleToggleWantToBuy(shoyu);
        });
        act(() => {
          satoPromise = result.current.handleToggleWantToBuy(sato);
        });
        shoyuResult = {
          ...shoyu,
          wantToBuy: true,
          sortedAt: "2026-12-20T05:00:00Z",
        };
        await act(async () => {
          shoyuToggle.resolve(shoyuResult);
          await shoyuPromise;
        });
        await act(async () => {
          satoToggle.resolve(satoToggled);
          await satoPromise;
        });
      } else {
        shoyuResult = { ...shoyu, name: "濃口醤油" };
        vi.mocked(updateStockItem)
          .mockReturnValueOnce(satoToggle.promise)
          .mockResolvedValueOnce(shoyuResult);
        let satoPromise: Promise<void> | undefined;
        act(() => {
          satoPromise = result.current.handleToggleWantToBuy(sato);
        });
        act(() => {
          result.current.handleOpenEdit(shoyu);
        });
        await act(async () => {
          await result.current.handleSave("濃口醤油", "調味料");
        });
        await act(async () => {
          satoToggle.resolve(satoToggled);
          await satoPromise;
        });
      }

      expect(byId(result.current.items, "1")).toEqual(shoyuResult);
      expect(byId(result.current.items, "3")).toEqual(satoToggled);
      expect(fetchStockItems).toHaveBeenCalledTimes(1);
    },
  );

  // E-1
  it("E-1 応答を待つ間に届いた取得が番号が古くて捨てられたなら、取り直さない", async () => {
    const { result } = await renderLoaded();
    const f1 = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(f1.promise);
    act(() => {
      triggerRealtime();
    });
    const f2List = [{ ...shoyu, name: "濃口醤油" }, miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(f2List);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(result.current.items).toEqual(f2List));

    const respond = holdUpdate(satoRecategorized);
    act(() => {
      result.current.handleOpenEdit(sato);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleSave("砂糖", "甘味料");
    });

    await act(async () => {
      f1.resolve(serverList);
    });
    expect(result.current.items).toEqual(f2List);

    await act(async () => {
      respond();
      await handler;
    });
    await act(async () => {});

    expect(result.current.items).toEqual([
      { ...shoyu, name: "濃口醤油" },
      miso,
      satoRecategorized,
    ]);
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  // F-1
  it("F-1 送る前に始めた F が、送ったあとに反映されたら R を取る", async () => {
    const { result } = await renderLoaded();
    const f = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(f.promise);
    act(() => {
      triggerRealtime();
    });

    const respond = holdUpdate(satoRecategorized);
    act(() => {
      result.current.handleOpenEdit(sato);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleSave("砂糖", "甘味料");
    });

    await act(async () => {
      f.resolve([shoyu, miso, satoRenamed]);
    });
    expect(byId(result.current.items, "3")?.name).toBe("上白糖");

    const refetched = [shoyu, miso, { ...satoRenamed, category: "甘味料" }];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(refetched);
    await act(async () => {
      respond();
      await handler;
    });

    await waitFor(() => expect(result.current.items).toEqual(refetched));
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  // F-2
  it("F-2 送る前に反映し終えた F は数えず、取り直さない", async () => {
    const { result } = await renderLoaded();
    const fetched = [shoyu, miso, satoRenamed];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(fetched);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() => expect(result.current.items).toEqual(fetched));

    const renamedResponse = { ...satoRenamed, category: "甘味料" };
    const respond = holdUpdate(renamedResponse);
    act(() => {
      result.current.handleOpenEdit(satoRenamed);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleSave("上白糖", "甘味料");
    });
    await act(async () => {
      respond();
      await handler;
    });
    await act(async () => {});

    expect(result.current.items).toEqual([shoyu, miso, renamedResponse]);
    expect(fetchStockItems).toHaveBeenCalledTimes(2);
  });

  // F-3
  it("F-3 画像ありの作成で、画像の更新の応答を待つ間に F が反映されたら R を取る", async () => {
    const { result } = await renderLoaded();
    vi.mocked(createStockItem).mockResolvedValueOnce(mirin);
    const respond = holdUpdate(mirinWithImage);
    let handler: Promise<void> | undefined;
    await act(async () => {
      handler = result.current.handleCreate(
        "みりん",
        "調味料",
        false,
        mirinImage,
        null,
      );
    });
    expect(updateStockItem).toHaveBeenCalledTimes(1);

    const shoyuRenamed = { ...shoyu, name: "濃口醤油" };
    vi.mocked(fetchStockItems).mockResolvedValueOnce([
      mirin,
      shoyuRenamed,
      miso,
      sato,
    ]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(byId(result.current.items, "1")?.name).toBe("濃口醤油"),
    );

    const refetched = [mirinWithImage, shoyuRenamed, miso, sato];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(refetched);
    await act(async () => {
      respond();
      await handler;
    });

    await waitFor(() => expect(result.current.items).toEqual(refetched));
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });

  // G-2
  it("G-2 F が反映され、応答の時点で別の取得も進行中でも、取り直しは 1 回だけ", async () => {
    const { result } = await renderLoaded();
    const respond = holdUpdate(satoRecategorized);
    act(() => {
      result.current.handleOpenEdit(sato);
    });
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleSave("砂糖", "甘味料");
    });

    vi.mocked(fetchStockItems).mockResolvedValueOnce([
      shoyu,
      miso,
      satoRenamed,
    ]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(byId(result.current.items, "3")?.name).toBe("上白糖"),
    );

    const f2 = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(f2.promise);
    act(() => {
      triggerRealtime();
    });
    const refetched = [shoyu, miso, { ...satoRenamed, category: "甘味料" }];
    vi.mocked(fetchStockItems).mockResolvedValueOnce(refetched);

    await act(async () => {
      respond();
      await handler;
    });
    await waitFor(() => expect(result.current.items).toEqual(refetched));

    await act(async () => {
      f2.resolve([shoyu, miso, satoRenamed]);
    });
    expect(result.current.items).toEqual(refetched);
    expect(fetchStockItems).toHaveBeenCalledTimes(4);
  });

  // H-1
  it.each([saveCase, toggleCase])(
    "H-1 $name: R が失敗しても、ハンドラは成功として終わり、応答を反映した一覧が残る",
    async (c) => {
      const { result, respond, handler } = await sendThenApplyFetch(c, () =>
        vi.mocked(fetchStockItems).mockRejectedValueOnce(new Error("圏外")),
      );

      await act(async () => {
        respond();
        await handler;
      });
      await act(async () => {});

      expect(fetchStockItems).toHaveBeenCalledTimes(3);
      expect(result.current.items).toEqual(c.responded);
      expect(result.current.mutationError).toBeNull();
      expect(result.current.error).toBeNull();
    },
  );

  // H-2
  it.each([saveCase, toggleCase])(
    "H-2 $name: R の完了を待たずにハンドラが終わり、R が届くと R の一覧になる",
    async (c) => {
      const r = deferred<StockItem[]>();
      const { result, respond, handler } = await sendThenApplyFetch(c, () =>
        vi.mocked(fetchStockItems).mockReturnValueOnce(r.promise),
      );

      await act(async () => {
        respond();
        await handler;
      });
      expect(fetchStockItems).toHaveBeenCalledTimes(3);
      expect(result.current.pendingToggleIds.size).toBe(0);

      await act(async () => {
        r.resolve(c.refetched);
      });
      expect(result.current.items).toEqual(c.refetched);
    },
  );

  // I-1 Issue #441（#435 の発見）
  it("I-1 切り替えの保留中に、他の端末が同じ商品を戻した一覧が反映されたら、成功のあとに取り直して他の端末の値を出す", async () => {
    const { result } = await renderLoaded();
    const respond = holdUpdate(satoWantedResponse);
    let handler: Promise<void> | undefined;
    act(() => {
      handler = result.current.handleToggleWantToBuy(sato);
    });

    // PATCH のコミットのあと、他の端末が砂糖を false に戻した。通知の取得 F は
    // それを運ぶが、保留中は押した値（true）で上書きされて隠れる。
    const satoRevertedByOther = {
      ...satoWantedResponse,
      wantToBuy: false,
      updatedAt: "2026-12-20T06:00:00Z",
    };
    vi.mocked(fetchStockItems).mockResolvedValueOnce([
      satoRevertedByOther,
      shoyu,
      miso,
    ]);
    await act(async () => {
      triggerRealtime();
    });
    await waitFor(() =>
      expect(byId(result.current.items, "3")?.updatedAt).toBe(
        "2026-12-20T06:00:00Z",
      ),
    );
    expect(byId(result.current.items, "3")?.wantToBuy).toBe(true);

    // 応答の時点で進行中の取得は無いが、F が反映されているので取り直す（#415）。
    // 取り直し R は通信を待つので、その応答はハンドラが Map から消したあとに届く。
    // すでに解決した Promise を返すと、Map から消す前に反映され押した値で隠れる。
    const r = deferred<StockItem[]>();
    vi.mocked(fetchStockItems).mockReturnValueOnce(r.promise);
    await act(async () => {
      respond();
      await handler;
    });
    expect(result.current.pendingToggleIds.size).toBe(0);

    await act(async () => {
      r.resolve([satoRevertedByOther, shoyu, miso]);
    });
    expect(result.current.items).toEqual([satoRevertedByOther, shoyu, miso]);
    expect(fetchStockItems).toHaveBeenCalledTimes(3);
  });
});
