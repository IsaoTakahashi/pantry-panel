import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createStockItem,
  deleteStockItem,
  fetchStockItems,
  updateStockItem,
} from "@/lib/api";
import { createGroup, updateGroupName } from "@/lib/authApi";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";
import type { StockItem } from "@/types/stockItem";
import { useStockItems } from "./useStockItems";

vi.mock("@/lib/api");
vi.mock("@/lib/authApi");
vi.mock("@/lib/useStockItemsRealtime");

const mockItems = [
  {
    id: "1",
    name: "醤油",
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: false,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-02T00:00:00Z",
    sortedAt: "2026-01-02T00:00:00Z",
  },
  {
    id: "2",
    name: "味噌",
    category: "調味料",
    imageUrl: null,
    sourceUrl: null,
    wantToBuy: true,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    sortedAt: "2026-01-01T00:00:00Z",
  },
];

// defaultArgs は effectiveGroupId が確定値であるケースを表す（isGroupConfirmed: true）。
// initialItems は常に null（SSR 初期値なしの従来経路）——initialItems 非null の
// 挙動は「initialItems (SSR)」describe ブロックで個別にテストする。
const defaultArgs: Parameters<typeof useStockItems> = [
  "test-token",
  "group-1",
  vi.fn(),
  true,
  null,
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("useStockItems", () => {
  describe("初期状態", () => {
    it("初期 state が正しく設定される", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

      const { result } = renderHook(() => useStockItems(...defaultArgs));

      expect(result.current.items).toEqual([]);
      expect(result.current.loading).toBe(true);
      expect(result.current.error).toBeNull();
      expect(result.current.isModalOpen).toBe(false);
      expect(result.current.urlModalOpen).toBe(false);
      expect(result.current.editingItem).toBeNull();
      expect(result.current.imageEditingItem).toBeNull();
      expect(result.current.confirmDeleteItem).toBeNull();
    });

    it("fetchStockItems が成功すると items が更新され loading: false になる", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

      const { result } = renderHook(() => useStockItems(...defaultArgs));

      await waitFor(() => {
        expect(result.current.loading).toBe(false);
      });

      expect(result.current.items).toEqual(mockItems);
      expect(result.current.error).toBeNull();
    });

    it("確定 groupId でのフェッチが失敗すると error がセットされ loading: false になる", async () => {
      vi.mocked(fetchStockItems).mockRejectedValue(new Error("HTTP 500"));

      const { result } = renderHook(() => useStockItems(...defaultArgs));

      await waitFor(() => {
        expect(result.current.loading).toBe(false);
      });

      expect(result.current.error).toBe("HTTP 500");
      expect(result.current.items).toEqual([]);
    });

    it("effectiveGroupId が未定義のときは fetchStockItems が呼ばれない", () => {
      const { result } = renderHook(() =>
        useStockItems("test-token", undefined, vi.fn(), false, null),
      );

      expect(fetchStockItems).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(true);
    });
  });

  describe("推測 groupId による先行フェッチと確定後の整合", () => {
    it("推測groupIdでの先行フェッチが確定前に開始される", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

      const { result } = renderHook(() =>
        useStockItems("test-token", "speculative-group", vi.fn(), false, null),
      );

      await waitFor(() => expect(result.current.loading).toBe(false));

      expect(fetchStockItems).toHaveBeenCalledWith(
        "test-token",
        "speculative-group",
      );
      expect(result.current.items).toEqual(mockItems);
    });

    it("確定値が推測値と一致する場合は再フェッチしない", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "group-1",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(fetchStockItems).toHaveBeenCalledTimes(1);

      rerender(["test-token", "group-1", vi.fn(), true, null]);

      // 再フェッチが起きないことを確認（非同期の追加呼び出しが無いことを待って確認）
      await waitFor(() => {
        expect(fetchStockItems).toHaveBeenCalledTimes(1);
      });
      expect(result.current.items).toEqual(mockItems);
    });

    it("確定値が推測値と異なる場合は確定値で再フェッチする", async () => {
      const speculativeItems = [mockItems[0]];
      const confirmedItems = [mockItems[1]];
      vi.mocked(fetchStockItems)
        .mockResolvedValueOnce(speculativeItems)
        .mockResolvedValueOnce(confirmedItems);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "speculative-group",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.items).toEqual(speculativeItems);

      rerender(["test-token", "confirmed-group", vi.fn(), true, null]);

      await waitFor(() => {
        expect(result.current.items).toEqual(confirmedItems);
      });

      expect(fetchStockItems).toHaveBeenCalledTimes(2);
      expect(fetchStockItems).toHaveBeenNthCalledWith(
        2,
        "test-token",
        "confirmed-group",
      );
    });

    it("推測フェーズのフェッチ失敗はerrorに反映しない", async () => {
      vi.mocked(fetchStockItems).mockRejectedValue(new Error("403 Forbidden"));

      const { result } = renderHook(() =>
        useStockItems("test-token", "speculative-group", vi.fn(), false, null),
      );

      await waitFor(() => expect(result.current.loading).toBe(false));

      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual([]);
    });

    it("確定フェッチより先行フェッチの応答が遅れて返っても確定結果が優先される", async () => {
      const speculativeDeferred = deferred<typeof mockItems>();
      const confirmedDeferred = deferred<typeof mockItems>();
      const confirmedItems = [mockItems[1]];

      vi.mocked(fetchStockItems)
        .mockReturnValueOnce(speculativeDeferred.promise)
        .mockReturnValueOnce(confirmedDeferred.promise);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "speculative-group",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      // 推測フェッチが in-flight のうちに確定値へ切り替える
      rerender(["test-token", "confirmed-group", vi.fn(), true, null]);

      // 確定フェッチが先に解決する
      await act(async () => {
        confirmedDeferred.resolve(confirmedItems);
        await confirmedDeferred.promise;
      });

      await waitFor(() => expect(result.current.items).toEqual(confirmedItems));
      expect(result.current.loading).toBe(false);

      // 古い推測フェッチの応答が遅れて返る
      await act(async () => {
        speculativeDeferred.resolve([mockItems[0]]);
        await speculativeDeferred.promise;
      });

      // 古い応答は items/error state に反映されない
      expect(result.current.items).toEqual(confirmedItems);
      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(false);
    });

    it("確定フェッチが先に成功した後、別idの古い推測フェッチが遅れて失敗してもerrorに反映されない（cancelledガードが id 切替を検出する）", async () => {
      // round 2 の修正は catch 内で isGroupConfirmedRef.current（ライブな確定状態）
      // を読むが、これは「id が変わっていなければ」という前提の上でのみ安全
      // （id が変わっていれば cleanup で cancelled = true になり catch 本体には
      // 到達しない）。この前提が壊れていないことを、resolve ではなく reject で
      // 確認する（上のテストの reject 版）。
      const speculativeDeferred = deferred<typeof mockItems>();
      const confirmedDeferred = deferred<typeof mockItems>();
      const confirmedItems = [mockItems[1]];

      vi.mocked(fetchStockItems)
        .mockReturnValueOnce(speculativeDeferred.promise)
        .mockReturnValueOnce(confirmedDeferred.promise);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "speculative-group",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      // 推測フェッチが in-flight のうちに、別の id で確定値へ切り替える
      rerender(["test-token", "confirmed-group", vi.fn(), true, null]);

      // 確定フェッチが先に解決する
      await act(async () => {
        confirmedDeferred.resolve(confirmedItems);
        await confirmedDeferred.promise;
      });

      await waitFor(() => expect(result.current.items).toEqual(confirmedItems));
      expect(result.current.loading).toBe(false);

      // 古い（別id の）推測フェッチが遅れて失敗する。isGroupConfirmedRef.current は
      // 既に true だが、この失敗は "speculative-group" に属しており、現在の
      // effectiveGroupId "confirmed-group" とは別物 ＝ cancelled が true のため
      // catch 本体（isGroupConfirmedRef の判定含む）には到達しない。
      await act(async () => {
        speculativeDeferred.reject(new Error("403 Forbidden"));
        await speculativeDeferred.promise.catch(() => {});
      });

      // 古い id の失敗は items/error state に反映されない
      expect(result.current.items).toEqual(confirmedItems);
      expect(result.current.error).toBeNull();
      expect(result.current.loading).toBe(false);
    });

    it("推測フェッチが失敗し同じidで確定すると一度だけ再フェッチされ、成功すればitemsが入りerrorはnullのまま", async () => {
      vi.mocked(fetchStockItems)
        .mockRejectedValueOnce(new Error("Network error"))
        .mockResolvedValueOnce(mockItems);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "group-1",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(fetchStockItems).toHaveBeenCalledTimes(1);
      // Decision 4: 推測フェーズの失敗は error に出さない
      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual([]);

      // 同じ id で確定する（effectiveGroupId 自体は変化しない）
      rerender(["test-token", "group-1", vi.fn(), true, null]);

      await waitFor(() => {
        expect(fetchStockItems).toHaveBeenCalledTimes(2);
      });
      expect(fetchStockItems).toHaveBeenNthCalledWith(
        2,
        "test-token",
        "group-1",
      );

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.items).toEqual(mockItems);
      expect(result.current.error).toBeNull();
    });

    it("再試行フェッチも失敗した場合はerrorが可視化され、それ以上の再試行は起きない", async () => {
      vi.mocked(fetchStockItems)
        .mockRejectedValueOnce(new Error("Network error"))
        .mockRejectedValueOnce(new Error("Retry also failed"));

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "group-1",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      await waitFor(() => expect(result.current.loading).toBe(false));
      expect(result.current.error).toBeNull();

      rerender(["test-token", "group-1", vi.fn(), true, null]);

      await waitFor(() => {
        expect(fetchStockItems).toHaveBeenCalledTimes(2);
      });
      await waitFor(() => expect(result.current.loading).toBe(false));

      // 2回目は確定フェッチなので Decision 4 の抑制は効かず、error が可視化される
      expect(result.current.error).toBe("Retry also failed");
      expect(result.current.items).toEqual([]);

      // 無限ループしないことの確認: rerender を追加しても3回目は呼ばれない
      rerender(["test-token", "group-1", vi.fn(), true, null]);
      await waitFor(() => {
        expect(fetchStockItems).toHaveBeenCalledTimes(2);
      });
    });

    it("推測フェッチが in-flight のうちに同じidで確定し、その後にフェッチが失敗するとerrorが可視化される（round 2: 確定が先、失敗が後）", async () => {
      const fetchDeferred = deferred<typeof mockItems>();
      vi.mocked(fetchStockItems).mockReturnValueOnce(fetchDeferred.promise);

      const { result, rerender } = renderHook(
        (props: Parameters<typeof useStockItems>) => useStockItems(...props),
        {
          initialProps: [
            "test-token",
            "group-1",
            vi.fn(),
            false,
            null,
          ] as Parameters<typeof useStockItems>,
        },
      );

      expect(fetchStockItems).toHaveBeenCalledTimes(1);
      expect(result.current.loading).toBe(true);

      // フェッチがまだ pending のうちに、同じ id で確定が先に届く。round 1 の
      // retry-trigger effect はこの時点で一度だけ実行されるが、
      // speculativeFailureRef はまだ未設定（失敗前）なので no-op で終わり、
      // effectiveGroupId/isGroupConfirmed は以後変化しないため、この effect は
      // 二度と実行されない。
      rerender(["test-token", "group-1", vi.fn(), true, null]);

      expect(fetchStockItems).toHaveBeenCalledTimes(1);

      // その後、in-flight だったフェッチが失敗する（一時的なネットワーク障害）。
      await act(async () => {
        fetchDeferred.reject(new Error("Network error"));
        await fetchDeferred.promise.catch(() => {});
      });

      await waitFor(() => expect(result.current.loading).toBe(false));

      // 失敗時点で isGroupConfirmed は既に true（ライブな ref 経由で検知される）
      // ため、error が可視化されなければならない。round 1 の
      // wasConfirmedAtFetchStart スナップショット（フェッチ開始時点では false）
      // だけに頼ると、この失敗は永久に握りつぶされ items は空のまま何も
      // 表示されない（本テストが検出する回帰）。
      expect(result.current.error).toBe("Network error");
      expect(result.current.items).toEqual([]);
      // 無限にリトライが積まれていないことも確認する
      expect(fetchStockItems).toHaveBeenCalledTimes(1);
    });
  });

  describe("initialItems (SSR)", () => {
    it("initialItems が非nullのとき、初回マウント時に items が即座に埋まり loading=false になる", () => {
      const initialItems: StockItem[] = [
        {
          id: "1",
          name: "初期商品",
          category: "調味料",
          imageUrl: null,
          sourceUrl: null,
          wantToBuy: false,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
          sortedAt: "2026-01-01T00:00:00Z",
        },
      ];

      const { result } = renderHook(() =>
        useStockItems("token", "group-1", vi.fn(), true, initialItems),
      );

      expect(result.current.items).toEqual(initialItems);
      expect(result.current.loading).toBe(false);
      expect(fetchStockItems).not.toHaveBeenCalled();
    });

    it("initialItems が null のとき、従来通り fetchStockItems が呼ばれる", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue([]);

      renderHook(() => useStockItems("token", "group-1", vi.fn(), true, null));

      await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
    });

    it("initialItems ありでも effectiveGroupId が変わったら再フェッチする", async () => {
      // initialItems を空配列にすると「SSR値が使われた」ことと「未フェッチの
      // 初期状態」が区別できないため、非空の initialItems と、group切替後の
      // fetch が返す別データを使い、fetch 後に items が実際に置き換わることまで
      // 確認する（スキップされた分岐で setItems が呼ばれない実装だと検出できない
      // ように）。
      const initialItems: StockItem[] = [mockItems[0]];
      const group2Items: StockItem[] = [mockItems[1]];
      vi.mocked(fetchStockItems).mockResolvedValue(group2Items);

      const { result, rerender } = renderHook(
        ({ groupId }) =>
          useStockItems("token", groupId, vi.fn(), true, initialItems),
        { initialProps: { groupId: "group-1" } },
      );
      expect(fetchStockItems).not.toHaveBeenCalled();
      expect(result.current.items).toEqual(initialItems);

      rerender({ groupId: "group-2" });

      await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));
      expect(fetchStockItems).toHaveBeenCalledWith("token", "group-2");
      await waitFor(() => expect(result.current.items).toEqual(group2Items));
    });

    it("initialItems ありでもaccessToken未確定（実際の起動順序）のうちはフェッチせず、後からtokenが来てもスキップは一度だけ消費済みのまま再フェッチしない", async () => {
      // 実運用の起動順序（コメント参照: client.auth.getSession() の解決待ちで
      // 初回レンダーは accessToken === undefined）を再現する discriminator。
      // skip-first-fetch ブロックを accessToken/effectiveGroupId ガードより前に
      // 置いてしまうと、このテストでは mount 時点（token 未確定）で
      // consumedInitialItemsRef が早々に true になり、token が確定した次の
      // render で「同じ id に対する初回 fetch」のはずが誤ってスキップされない
      // （= fetch が呼ばれてしまう）リグレッションを検出する。
      vi.mocked(fetchStockItems).mockResolvedValue([]);
      const initialItems: StockItem[] = [];

      const { rerender } = renderHook(
        ({ token }: { token: string | undefined }) =>
          useStockItems(token, "group-1", vi.fn(), true, initialItems),
        { initialProps: { token: undefined as string | undefined } },
      );
      expect(fetchStockItems).not.toHaveBeenCalled();

      rerender({ token: "token" });

      // token が確定しても、同じ effectiveGroupId に対する initialItems の
      // skip は一度だけ有効なまま——fetch は呼ばれない。
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(fetchStockItems).not.toHaveBeenCalled();
    });
  });

  describe("accessToken の差し替え（スライディング更新の TOKEN_REFRESHED）", () => {
    it("initialItems あり: accessToken だけ変わっても、再取得せず loading にもならない", async () => {
      const initialItems: StockItem[] = [mockItems[0]];
      const { result, rerender } = renderHook(
        ({ token }: { token: string }) =>
          useStockItems(token, "group-1", vi.fn(), true, initialItems),
        { initialProps: { token: "old-token" } },
      );
      expect(fetchStockItems).not.toHaveBeenCalled();

      rerender({ token: "new-token" });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(fetchStockItems).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);
      expect(result.current.items).toEqual(initialItems);
    });

    it("取得済み: accessToken だけ変わっても再取得せず、items を保ったまま loading にならない", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      const { result, rerender } = renderHook(
        ({ token }: { token: string }) =>
          useStockItems(token, "group-1", vi.fn(), true, null),
        { initialProps: { token: "old-token" } },
      );
      await waitFor(() => expect(result.current.items).toEqual(mockItems));
      expect(fetchStockItems).toHaveBeenCalledTimes(1);

      rerender({ token: "new-token" });
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(fetchStockItems).toHaveBeenCalledTimes(1);
      expect(result.current.loading).toBe(false);
      expect(result.current.items).toEqual(mockItems);
    });

    it("差し替え後の書き込み・Realtime 再取得は新しい accessToken を使う", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      const { result, rerender } = renderHook(
        ({ token }: { token: string }) =>
          useStockItems(token, "group-1", vi.fn(), true, null),
        { initialProps: { token: "old-token" } },
      );
      await waitFor(() => expect(result.current.items).toEqual(mockItems));
      rerender({ token: "new-token" });
      vi.mocked(fetchStockItems).mockClear();

      const onChange = vi.mocked(useStockItemsRealtime).mock.calls.at(-1)?.[0];
      await act(async () => {
        onChange?.();
      });

      expect(fetchStockItems).toHaveBeenCalledWith("new-token", "group-1");
    });

    it("accessToken が無くなって戻ったときは取り直す（ログアウト→ログイン相当）", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      const { result, rerender } = renderHook(
        ({ token }: { token: string | undefined }) =>
          useStockItems(token, "group-1", vi.fn(), true, null),
        { initialProps: { token: "t1" as string | undefined } },
      );
      await waitFor(() => expect(result.current.items).toEqual(mockItems));

      rerender({ token: undefined });
      rerender({ token: "t2" });

      await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(2));
      expect(fetchStockItems).toHaveBeenLastCalledWith("t2", "group-1");
    });
  });

  describe("handleCreate", () => {
    it("handleCreate が成功すると items が更新され error が null になる", async () => {
      const createdItem = { ...mockItems[0], id: "3", name: "塩" };
      vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
      vi.mocked(createStockItem).mockResolvedValue(createdItem);

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await result.current.handleCreate("塩", "調味料", false, null, null);
      });

      expect(result.current.error).toBeNull();
      expect(result.current.items).toHaveLength(3);
    });

    it("handleCreate が API エラーを caller に re-throw する（ページレベル error はセットしない）", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(createStockItem).mockRejectedValue(
        new Error("商品の追加に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await expect(
          result.current.handleCreate("塩", "調味料", false, null, null),
        ).rejects.toThrow("商品の追加に失敗しました");
      });

      // ページレベルエラー state は変更されない。モーダル側がエラーを表示する責務を持つ
      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual(mockItems);
    });
  });

  describe("handleToggleWantToBuy", () => {
    it("handleToggleWantToBuy が API エラーで楽観的更新を戻す", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(updateStockItem).mockRejectedValue(
        new Error("更新に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      const itemsBefore = result.current.items;

      await act(async () => {
        await result.current.handleToggleWantToBuy(mockItems[0]);
      });

      // 楽観的更新が元に戻る
      expect(result.current.items).toEqual(itemsBefore);
      // 変更の失敗は一覧の取得の失敗（error）とは別に、操作ごとの文言で伝える（#379）
      expect(result.current.mutationError).toBe(
        "買いたいの切り替えに失敗しました",
      );
      expect(result.current.error).toBeNull();
    });

    it("handleToggleWantToBuy が成功すると error が null になる", async () => {
      const toggledItem = { ...mockItems[0], wantToBuy: true };
      vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
      vi.mocked(updateStockItem).mockResolvedValue(toggledItem);

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await result.current.handleToggleWantToBuy(mockItems[0]);
      });

      expect(result.current.error).toBeNull();
    });
  });

  describe("handleDelete と handleConfirmDelete", () => {
    it("handleDelete を呼ぶと confirmDeleteItem がセットされる", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleDelete(mockItems[0]);
      });

      expect(result.current.confirmDeleteItem).toEqual(mockItems[0]);
      expect(deleteStockItem).not.toHaveBeenCalled();
    });

    it("handleConfirmDelete が成功すると confirmDeleteItem が null にリセットされ items が更新される", async () => {
      vi.mocked(fetchStockItems).mockResolvedValueOnce(mockItems);
      vi.mocked(deleteStockItem).mockResolvedValue(undefined);

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleDelete(mockItems[0]);
      });
      expect(result.current.confirmDeleteItem).toEqual(mockItems[0]);

      await act(async () => {
        await result.current.handleConfirmDelete();
      });

      expect(result.current.confirmDeleteItem).toBeNull();
      expect(result.current.items).toEqual([mockItems[1]]);
      expect(result.current.error).toBeNull();
    });

    it("handleConfirmDelete が API エラーで mutationError をセットし、error は変えず、商品は残る", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(deleteStockItem).mockRejectedValue(
        new Error("削除に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleDelete(mockItems[0]);
      });

      await act(async () => {
        await result.current.handleConfirmDelete();
      });

      expect(result.current.mutationError).toBe("削除できませんでした");
      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual(mockItems);
    });

    it("handleConfirmDelete が API エラーで confirmDeleteItem を null にリセットする", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(deleteStockItem).mockRejectedValue(
        new Error("削除に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleDelete(mockItems[0]);
      });
      expect(result.current.confirmDeleteItem).toEqual(mockItems[0]);

      await act(async () => {
        await result.current.handleConfirmDelete();
      });

      expect(result.current.confirmDeleteItem).toBeNull();
      expect(result.current.mutationError).toBe("削除できませんでした");
    });
  });

  describe("handleSave", () => {
    it("handleSave が API エラーを呼び出し元に投げ、ページの error はセットせず編集中の商品を保つ", async () => {
      // 編集モーダルが catch してモーダル内にエラーを出すため、投げ直す（#377）
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      const saveError = new Error("HTTP 409");
      vi.mocked(updateStockItem).mockRejectedValue(saveError);

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleOpenEdit(mockItems[0]);
      });

      await act(async () => {
        await expect(
          result.current.handleSave("濃口醤油", "調味料"),
        ).rejects.toBe(saveError);
      });

      expect(result.current.error).toBeNull();
      expect(result.current.items).toEqual(mockItems);
      expect(result.current.editingItem).toEqual(mockItems[0]);
    });
  });

  describe("handleImageSelect", () => {
    it("handleImageSelect が API エラーで mutationError をセットし、error は変えない", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(updateStockItem).mockRejectedValue(
        new Error("画像の更新に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      act(() => {
        result.current.handleOpenImageEdit(mockItems[0]);
      });

      await act(async () => {
        await result.current.handleImageSelect("https://example.com/image.jpg");
      });

      expect(result.current.mutationError).toBe("画像を変更できませんでした");
      expect(result.current.error).toBeNull();
    });
  });

  describe("handleRenameGroup", () => {
    it("handleRenameGroup が API エラーで mutationError をセットし、error は変えない", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(updateGroupName).mockRejectedValue(
        new Error("グループ名の更新に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await result.current.handleRenameGroup("group-1", "新しい名前");
      });

      expect(result.current.mutationError).toBe(
        "グループ名を変更できませんでした",
      );
      expect(result.current.error).toBeNull();
    });
  });

  describe("handleCreateNewGroup", () => {
    it("handleCreateNewGroup が API エラーで mutationError をセットし、error は変えない", async () => {
      vi.mocked(fetchStockItems).mockResolvedValue(mockItems);
      vi.mocked(createGroup).mockRejectedValue(
        new Error("グループの作成に失敗しました"),
      );

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      await act(async () => {
        await result.current.handleCreateNewGroup("新しいグループ");
      });

      expect(result.current.mutationError).toBe(
        "グループを作成できませんでした",
      );
      expect(result.current.error).toBeNull();
    });
  });

  describe("useStockItemsRealtime", () => {
    it("Realtime 通知で fetchStockItems が再取得される", async () => {
      vi.mocked(fetchStockItems)
        .mockResolvedValueOnce(mockItems)
        .mockResolvedValueOnce(mockItems);

      let captureOnChange: (() => void) | undefined;
      vi.mocked(useStockItemsRealtime).mockImplementation((cb) => {
        captureOnChange = cb;
      });

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(result.current.loading).toBe(false));

      const callsBefore = vi.mocked(fetchStockItems).mock.calls.length;

      act(() => {
        captureOnChange?.();
      });

      await waitFor(() => {
        expect(fetchStockItems).toHaveBeenCalledTimes(callsBefore + 1);
      });
    });

    // Issue #338 / #360 design.md D6: 取得はすべて 1 本の順序で扱い、後に始めた
    // 取得の結果だけを残す。古い在庫の表示中はマウント時の取得と SUBSCRIBED の
    // 再取得がほぼ同時に走るため、ここが崩れると古い応答で一覧が戻る。
    it("最初の取得の応答が Realtime の再取得より遅れて届いても、後に始めた再取得の結果が残る", async () => {
      const newerItems = [mockItems[1]];
      const initial = deferred<typeof mockItems>();
      const refetch = deferred<typeof mockItems>();
      vi.mocked(fetchStockItems)
        .mockReturnValueOnce(initial.promise)
        .mockReturnValueOnce(refetch.promise);

      let captureOnChange: (() => void) | undefined;
      vi.mocked(useStockItemsRealtime).mockImplementation((cb) => {
        captureOnChange = cb;
      });

      const { result } = renderHook(() => useStockItems(...defaultArgs));
      await waitFor(() => expect(fetchStockItems).toHaveBeenCalledTimes(1));

      act(() => {
        captureOnChange?.();
      });
      expect(fetchStockItems).toHaveBeenCalledTimes(2);

      await act(async () => {
        refetch.resolve(newerItems);
      });
      await act(async () => {
        initial.resolve(mockItems);
      });

      expect(result.current.items).toEqual(newerItems);
    });
  });
});
