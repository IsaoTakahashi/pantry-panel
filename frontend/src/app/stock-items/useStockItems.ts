import { useCallback, useEffect, useRef, useState } from "react";
import {
  createStockItem,
  deleteStockItem,
  fetchStockItems,
  HttpError,
  updateStockItem,
} from "@/lib/api";
import { createGroup, updateGroupName } from "@/lib/authApi";
import { clearStockItemsPageCache } from "@/lib/stockItemsPageCache";
import { refreshAccessToken } from "@/lib/supabaseClient";
import { useStockItemsRealtime } from "@/lib/useStockItemsRealtime";
import type { StockItem } from "@/types/stockItem";
import { isSnapshotStale } from "./snapshotAge";
import {
  addStockItem,
  removeStockItem,
  replaceStockItem,
} from "./stockItemsList";

type Prefill = {
  name: string;
  imageUrl: string | null;
  sourceUrl: string | null;
};

type UseStockItemsOptions = {
  // 描画時刻（SSR）。渡すと、保存済み HTML など古い一覧の表示を判定する。
  renderedAt?: number;
  // 古い一覧を表示中の取得が拒否されたとき、保存済みの一覧を消した後で呼ばれる。
  // 401 はトークン更新後の取得も 401 だったとき（または更新できなかったとき）。
  // 403 での画面移動は AuthGuard が所属の確定結果から行うので、呼び出し側は
  // 移動しなくてよい。
  onAccessDenied?: (status: 401 | 403) => void;
};

type UseStockItemsReturn = {
  items: StockItem[];
  // 古い一覧を表示していて最新が未着の間だけ、描画からの経過ミリ秒。それ以外は null。
  staleAgeMs: number | null;
  loading: boolean;
  error: string | null;
  // 変更（切り替え・削除・画像・グループ名・グループ作成）の失敗。一覧の取得の
  // 失敗（error）とは分け、一覧を残したまま帯で知らせる。
  mutationError: string | null;
  dismissMutationError: () => void;
  isModalOpen: boolean;
  urlModalOpen: boolean;
  prefill: Prefill;
  editingItem: StockItem | null;
  imageEditingItem: StockItem | null;
  confirmDeleteItem: StockItem | null;
  handleCreate: (
    name: string,
    category: string,
    wantToBuy: boolean,
    imageUrl: string | null,
    sourceUrl: string | null,
  ) => Promise<void>;
  handleSave: (name: string, category: string) => Promise<void>;
  // 「買いたい」の PATCH の応答を待っている商品の id。画面はこの商品のトグルと
  // 削除を無効にする（Issue #408）。
  pendingToggleIds: ReadonlySet<string>;
  handleToggleWantToBuy: (item: StockItem) => Promise<void>;
  handleDelete: (item: StockItem) => void;
  handleCancelDelete: () => void;
  handleConfirmDelete: () => Promise<void>;
  handleOpenEdit: (item: StockItem) => void;
  handleCloseEdit: () => void;
  handleOpenImageEdit: (item: StockItem) => void;
  handleCloseImageEdit: () => void;
  handleImageSelect: (imageUrl: string | null) => Promise<void>;
  handleRenameGroup: (groupId: string, name: string) => Promise<void>;
  handleCreateNewGroup: (name: string) => Promise<void>;
  handleExtracted: (
    name: string,
    imageUrl: string | null,
    sourceUrl: string,
  ) => void;
  handleCloseCreateModal: () => void;
  setIsModalOpen: (open: boolean) => void;
  setUrlModalOpen: (open: boolean) => void;
};

function isAccessDenied(
  err: unknown,
): err is HttpError & { status: 401 | 403 } {
  return err instanceof HttpError && (err.status === 401 || err.status === 403);
}

export function useStockItems(
  accessToken: string | undefined,
  // 書き込み系ハンドラ（handleCreate / handleSave / handleToggleWantToBuy /
  // handleConfirmDelete / handleImageSelect / handleRenameGroup）は全て
  // effectiveGroupId（確定した所属グループ、または未確定の間の推測値
  // ——AuthContext の initialGroupId。SSRのcookieまたはlocalStorage由来）へ
  // 書き込みを送る。所属が未確定でも操作は止めない。書き込みの可否はバック
  // エンドの所属確認で決まり（#182 以降の挙動）、拒否（403）されたら
  // refreshGroup で所属を取り直す。
  effectiveGroupId: string | undefined,
  refreshGroup: () => Promise<void>,
  isGroupConfirmed: boolean,
  initialItems: StockItem[] | null,
  { renderedAt, onAccessDenied }: UseStockItemsOptions = {},
): UseStockItemsReturn {
  const [items, setItems] = useState<StockItem[]>(initialItems ?? []);
  const [staleAgeMs, setStaleAgeMs] = useState<number | null>(null);
  const [loading, setLoading] = useState(initialItems === null);
  const [error, setError] = useState<string | null>(null);
  const [mutationError, setMutationError] = useState<string | null>(null);
  const [pendingToggleIds, setPendingToggleIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // 同じ描画の中で 2 回呼ばれても弾くため、同期的に読める ref でも持つ。
  const pendingToggleIdsRef = useRef<Set<string>>(new Set());
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [urlModalOpen, setUrlModalOpen] = useState(false);
  const [prefill, setPrefill] = useState<Prefill>({
    name: "",
    imageUrl: null,
    sourceUrl: null,
  });
  const [editingItem, setEditingItem] = useState<StockItem | null>(null);
  const [imageEditingItem, setImageEditingItem] = useState<StockItem | null>(
    null,
  );
  const [confirmDeleteItem, setConfirmDeleteItem] = useState<StockItem | null>(
    null,
  );

  // レビュー指摘の修正: 推測フェーズのフェッチが失敗し、かつ後から確定した
  // effectiveGroupId が失敗時と同じ id だった場合、Decision 2（依存配列不変で
  // 再実行スキップ）と Decision 4（推測フェーズの失敗は error に出さない）が
  // 組み合わさると、失敗が永久に握りつぶされ items が空のまま何も表示されない
  // 状態になる（一時的なネットワーク障害でも再試行されない）。この ref は
  // 「現在の effectiveGroupId に対する直近の推測フェッチが失敗したか」を記録し、
  // state ではなく ref で持つことで、記録すること自体が再レンダー/再実行の
  // トリガーにならないようにする。
  const speculativeFailureRef = useRef<string | undefined>(undefined);
  // 上記の再試行を main fetch effect に伝える唯一の手段。isGroupConfirmed 自体は
  // 引き続き依存配列に含めない（Decision 2 を維持し、成功済みの推測フェッチに対する
  // 不要な再フェッチを起こさないため）。
  const [retryTick, setRetryTick] = useState(0);

  // レビュー指摘の修正（round 2）: 上記の再試行トリガー effect は自身の依存配列
  // （[isGroupConfirmed, effectiveGroupId]）が変化した時にしか実行されない。
  // 「確定が先に来て（そのときはまだ ref が未設定で no-op）、その後にフェッチが
  // 失敗する」という順序では、失敗が記録された時点でこの effect の依存配列は
  // もう二度と変化せず、記録された失敗が永久に見過ごされる。これを防ぐため、
  // catch 処理では effect 開始時点のスナップショット（過去の
  // wasConfirmedAtFetchStart）ではなく、catch が実際に実行される瞬間の最新の
  // isGroupConfirmed をこの ref から読む。毎レンダーで直接代入するだけなので
  // useEffect は不要（"常に最新値を指す ref" の標準パターン）。
  const isGroupConfirmedRef = useRef(isGroupConfirmed);
  isGroupConfirmedRef.current = isGroupConfirmed;

  // initialItems は SSR が渡した「マウント時点の effectiveGroupId に対する
  // 最新値」。同じ id に対する初回 fetch effect を一度だけスキップするための
  // ガード。effectiveGroupId が変わったら（switchGroup 等）通常通り fetch する。
  const consumedInitialItemsRef = useRef(false);

  // 古さは render 中に現在時刻を読むと hydration が合わなくなるため、mount 後に
  // 判定する。取得 effect も同じ判定結果を読む（宣言順に実行される）。古い一覧を
  // 表示している間（最新を反映するまで）true。取得の種類ではなくこの状態で、
  // Loading にするか・失敗をページのエラーにするかを決める。
  const staleActiveRef = useRef(false);
  // 古い一覧が属するグループ。SSR が渡した一覧はマウント時点のグループのもの。
  const [snapshotGroupId] = useState(effectiveGroupId);
  useEffect(() => {
    const now = Date.now();
    const stale =
      initialItems !== null &&
      renderedAt !== undefined &&
      isSnapshotStale(renderedAt, now);
    staleActiveRef.current = stale;
    setStaleAgeMs(stale && renderedAt !== undefined ? now - renderedAt : null);
  }, [initialItems, renderedAt]);

  // 取得（メイン・Realtime の再取得・古い表示時の取得）は 1 本の連番で順序を
  // 守る。応答時に、すでに反映した番号より古ければ捨てる（Issue #338, design D6）。
  // 「最新に始めた取得」ではなく「最後に反映した番号」と比べるので、新しい取得が
  // 未着のうちに古い取得が成功すれば反映される。
  const latestFetchRef = useRef(0);
  const lastAppliedRef = useRef(0);

  // 取得中にグループが切り替わると、前のグループの結果が後から届く。取得時の
  // groupId が今のグループと違う結果は、成功も失敗も捨てる。
  const effectiveGroupIdRef = useRef(effectiveGroupId);
  effectiveGroupIdRef.current = effectiveGroupId;

  // 「買いたい」の PATCH の保留中の商品の、押した後の wantToBuy（id → 値）。
  // 保留中に取り直した一覧は、PATCH のコミット前の値を運びうるので、反映のとき
  // この値で wantToBuy だけを上書きする（Issue #413）。
  // 変更の成功を手元に反映するとき（applyLocal）も、同じ商品の編集・画像の変更の
  // 応答が押す前の値を運びうるので、同じく上書きする（Issue #424）。
  const optimisticWantToBuyRef = useRef<Map<string, boolean>>(new Map());
  const withOptimisticWantToBuy = useCallback((list: StockItem[]) => {
    const optimistic = optimisticWantToBuyRef.current;
    if (optimistic.size === 0) return list;
    return list.map((i) =>
      optimistic.has(i.id)
        ? { ...i, wantToBuy: optimistic.get(i.id) as boolean }
        : i,
    );
  }, []);

  // 反映した取得の数。捨てた取得と自分の変更の反映（applyLocal）は数えない。
  // 変更を送る前の数と比べ、応答を待つ間に取得が反映されたかを知る（#415, D1）。
  const appliedFetchCountRef = useRef(0);

  const applyFetched = useCallback(
    (fetchId: number, groupId: string | undefined, data: StockItem[]) => {
      if (groupId !== effectiveGroupIdRef.current) return;
      if (fetchId < lastAppliedRef.current) return;
      lastAppliedRef.current = fetchId;
      appliedFetchCountRef.current += 1;
      staleActiveRef.current = false;
      setItems(withOptimisticWantToBuy(data));
      setStaleAgeMs(null);
    },
    [withOptimisticWantToBuy],
  );

  // 変更の成功を手元の一覧に反映する。取得と同じ通し番号に乗せるので、書き換え
  // より前に始めた取得の応答は applyFetched で捨てられる（Issue #371, D2）。
  // 次のときは、他の端末の変更を失わないよう書き換えのあとに取り直す。
  // - 進行中の取得があった（その取得が運ぶ変更を捨てるため。#378）
  // - 変更を送ってから（since の後に）取得が反映された。応答の行は自分の書き込みの
  //   時点の行で、その取得が運んだより新しい書き込みを消しうる（#415, D1）
  const applyLocal = useCallback(
    (
      groupId: string | undefined,
      update: (prev: StockItem[]) => StockItem[],
      since: number,
    ) => {
      if (groupId !== effectiveGroupIdRef.current) return;
      const pending = latestFetchRef.current > lastAppliedRef.current;
      const fetchAppliedSince = appliedFetchCountRef.current > since;
      lastAppliedRef.current = ++latestFetchRef.current;
      setItems((prev) => withOptimisticWantToBuy(update(prev)));
      if (!(pending || fetchAppliedSince) || !groupId) return;
      const fetchId = ++latestFetchRef.current;
      fetchStockItems(accessTokenRef.current, groupId)
        .then((data) => applyFetched(fetchId, groupId, data))
        .catch(() => {});
    },
    [applyFetched, withOptimisticWantToBuy],
  );

  const onAccessDeniedRef = useRef(onAccessDenied);
  onAccessDeniedRef.current = onAccessDenied;

  // 古い一覧を表示中の取得が失敗したときの扱い。認証・所属の拒否でなければ
  // （圏外など）一覧と印を残し、ページ全体のエラーにしない。401 はトークンを
  // 1 回更新して取り直し、通れば反映する。更新が圏外で失敗したときも残す。
  // 更新を拒否された・更新後も 401・403 なら保存済みの一覧を消す。
  // fetchId は拒否された元の取得の番号。それより後に始めた取得が反映済みなら
  // 認証・所属は確かめられているので、入口・更新の後・取り直しの失敗の後で
  // 捨てる。取り直しの失敗も、取り直しの番号ではなく元の番号で比べる（#396, D1）。
  const handleStaleRejection = useCallback(
    async (err: unknown, groupId: string, fetchId: number): Promise<void> => {
      if (fetchId < lastAppliedRef.current) return;
      let rejection = err;
      if (isAccessDenied(rejection) && rejection.status === 401) {
        const refreshed = await refreshAccessToken();
        if (fetchId < lastAppliedRef.current) return;
        if (refreshed.kind === "offline") return;
        if (refreshed.kind === "refreshed") {
          const retryId = ++latestFetchRef.current;
          try {
            applyFetched(
              retryId,
              groupId,
              await fetchStockItems(refreshed.token, groupId),
            );
            return;
          } catch (retryErr) {
            if (fetchId < lastAppliedRef.current) return;
            rejection = retryErr;
          }
        }
      }
      if (groupId !== effectiveGroupIdRef.current) return;
      if (!isAccessDenied(rejection)) return;
      // 拒否が確定したら古い表示の取り直しを止め、同じ消去・通知を繰り返さない。
      // 一覧も空にする。後続の所属の取り直しが失敗しても、拒否されたグループの
      // 一覧が印なしで「最新」に見えて残らないようにする（401 も同じ扱い）。
      staleActiveRef.current = false;
      setItems([]);
      setStaleAgeMs(null);
      await clearStockItemsPageCache();
      onAccessDeniedRef.current?.(rejection.status);
    },
    [applyFetched],
  );

  // アクセストークンは ref で持ち、取得 effect の依存から外す。スライディング
  // 更新（TOKEN_REFRESHED）でトークンの値だけが変わったときに、一覧を
  // "Loading..." に戻して全件を取り直さないため（取得の可否は「トークンが
  // あるか」だけで決める）。取得・Realtime の再取得は常に最新のトークンを
  // この ref から読む。
  const accessTokenRef = useRef(accessToken);
  accessTokenRef.current = accessToken;
  const hasAccessToken = Boolean(accessToken);

  // biome-ignore lint/correctness/useExhaustiveDependencies: retryTick is a deliberate re-run trigger only (bumped by the retry-trigger effect below) — its value is never read in the body, so Biome sees it as "unnecessary", but removing it would break the round-1 retry mechanism (Decision 2: effectiveGroupId alone must not force a re-run when unchanged).
  useEffect(() => {
    // accessToken か effectiveGroupId のどちらかが無ければ fetch しない。
    // effectiveGroupId は initialGroupId の遅延初期化により初回レンダーから
    // 存在しうるが、session（したがって accessToken）は client.auth.getSession()
    // の Promise 解決を待つため初回レンダーでは null。ここで accessToken も
    // ガードしないと、初回の fetchStockItems 呼び出しが Authorization ヘッダ無しで
    // 発火し、バックエンドの jwtGroupMW に 401 で弾かれる（コールドスタート毎に
    // 無駄なリクエストが飛ぶ）。getSession() はネットワーク往復のない同期的な
    // localStorage 読み取りなので、session 解決（ほぼ同一 tick）と
    // effectiveGroupId 確定の両方が揃い次第すぐ fetch は始まり、
    // /api/groups/me の応答より十分早い ― このガードを追加しても並列化の効果は
    // 損なわれない。
    // 値がある場合は確定/推測を問わずただちに fetch する。推測値→確定値のように
    // effectiveGroupId 自体が変化すれば依存配列の変化で自動的に再フェッチされ、
    // 変化しなければ（推測値=確定値）React が自動的に再実行をスキップする。
    const token = accessTokenRef.current;
    if (!token || !effectiveGroupId) return;

    // SSR が渡した initialItems は「今の effectiveGroupId に対する最新値」。
    // 初回だけそれを信頼して fetch をスキップする（一度消費したら以後は
    // 通常通り fetch する——effectiveGroupId が変わった場合も含む）。
    // 古い一覧なら信頼せず、マウント直後に最新を取得する。
    if (
      !consumedInitialItemsRef.current &&
      initialItems !== null &&
      effectiveGroupId
    ) {
      consumedInitialItemsRef.current = true;
      if (!staleActiveRef.current) return;
    }
    // 古い一覧は元のグループのもの。別のグループに変わったら捨てて通常の取得にする。
    // トークンだけが変わったときは古い表示を続ける。
    if (staleActiveRef.current && effectiveGroupId !== snapshotGroupId) {
      staleActiveRef.current = false;
      setStaleAgeMs(null);
      setItems([]);
    }
    const isStaleFetch = staleActiveRef.current;

    // effectiveGroupId が実際に変わっていたら、古い id に対する失敗記録は無効。
    // 新しい id の結果でこの後上書きされる。
    if (speculativeFailureRef.current !== effectiveGroupId) {
      speculativeFailureRef.current = undefined;
    }

    // 推測フェッチと確定フェッチが短時間に連続発火しうるため、ネットワーク応答が
    // 逆順で返ってきても新しい fetch の結果が古い fetch の結果に上書きされないよう
    // ガードする。
    let cancelled = false;
    const fetchId = ++latestFetchRef.current;

    // 古い一覧を表示している間は一覧を残し、Loading に切り替えない。
    if (!isStaleFetch) setLoading(true);
    setError(null);
    fetchStockItems(token, effectiveGroupId)
      .then((data) => {
        if (cancelled) return;
        if (speculativeFailureRef.current === effectiveGroupId) {
          speculativeFailureRef.current = undefined;
        }
        applyFetched(fetchId, effectiveGroupId, data);
      })
      .catch(async (err) => {
        if (cancelled) return;
        if (isStaleFetch) {
          await handleStaleRejection(err, effectiveGroupId, fetchId);
          return;
        }
        // 新しい取得がすでに反映済みなら、この古い取得の失敗は見せない。
        if (fetchId < lastAppliedRef.current) return;
        // cancelled が false ということは、この fetch を開始してから
        // effectiveGroupId が変わっていない（変われば cleanup で cancelled = true
        // になる）＝ここでの isGroupConfirmedRef.current は「今まさに失敗した、
        // この同じ id」の確定状態を指す。effect 開始時点のスナップショット
        // （旧 wasConfirmedAtFetchStart）だと、「確定が先に来て（まだ ref 未設定で
        // no-op）、その後にフェッチが失敗する」という順序を取りこぼす
        // （round 2 で判明した抜け）ため、必ず catch 実行時点の最新値を読む。
        //
        // 推測フェーズ（未確定）のフェッチ失敗はユーザーに見せない。キャッシュされた
        // groupId が古い（脱退済み・別アカウントの残留キャッシュ）ことによる 403 等は
        // 実装の都合であり、確定フェッチの結果のみが正となる。
        if (isGroupConfirmedRef.current) {
          setError(err instanceof Error ? err.message : "操作に失敗しました");
        } else {
          // この id に対する確定はまだ来ていない。403 のような「古い id だから
          // 失敗した」ケースと、単なる一時的なネットワーク障害を実装上区別できない
          // ため、後で同じ id が確定した際に一度だけ再試行できるよう記録しておく
          // （下の retry effect 参照）。
          speculativeFailureRef.current = effectiveGroupId;
          // 403 は、推測グループがもう所属でない合図でもある。所属を取り直せば、
          // 所属なしなら /no-group へ移り、確定すれば上の再試行が走る。
          if (isAccessDenied(err) && err.status === 403) {
            onAccessDeniedRef.current?.(403);
          }
        }
      })
      .finally(() => {
        if (cancelled) return;
        setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [
    hasAccessToken,
    effectiveGroupId,
    retryTick,
    applyFetched,
    handleStaleRejection,
    snapshotGroupId,
  ]);

  // 古い一覧の取得が圏外で失敗したまま通信が戻ったとき、印が残り続けないよう、
  // 古い一覧を表示している間だけ online / 画面復帰で最新を取り直す。トークンの
  // 変化では取り直さない（#362）。進行中の取り直しには重ねない。
  const isStaleShown = staleAgeMs !== null;
  const staleRefetchInFlightRef = useRef(false);
  useEffect(() => {
    if (!isStaleShown) return;
    let disposed = false;
    const refetch = () => {
      const groupId = effectiveGroupIdRef.current;
      if (
        !staleActiveRef.current ||
        staleRefetchInFlightRef.current ||
        !groupId ||
        !accessTokenRef.current
      ) {
        return;
      }
      staleRefetchInFlightRef.current = true;
      const fetchId = ++latestFetchRef.current;
      fetchStockItems(accessTokenRef.current, groupId)
        .then((data) => {
          if (!disposed) applyFetched(fetchId, groupId, data);
        })
        .catch((err) => {
          if (!disposed) return handleStaleRejection(err, groupId, fetchId);
        })
        .finally(() => {
          staleRefetchInFlightRef.current = false;
        });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") refetch();
    };
    window.addEventListener("online", refetch);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      disposed = true;
      window.removeEventListener("online", refetch);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [isStaleShown, applyFetched, handleStaleRejection]);

  // レビュー指摘の修正: 推測フェーズで失敗した effectiveGroupId が、そのまま同じ id
  // で確定した場合に限り、一度だけ再フェッチを起こす。main fetch effect は
  // isGroupConfirmed を依存配列に含めない（Decision 2）ため、id が変わらない
  // 確定では自動的には再実行されない。ここで retryTick を 1 つ進めることでのみ
  // 再実行させる。id が一致しなければ（= 通常は effectiveGroupId 自体の変化で
  // 再フェッチされるケース）何もしない。再試行を積んだ直後に記録をクリアするため、
  // 再試行自体が失敗しても無限ループにはならない（2 回目は確定済みなので
  // Decision 4 の抑制は効かず、通常どおり error が可視化されて終端する）。
  useEffect(() => {
    if (
      isGroupConfirmed &&
      speculativeFailureRef.current === effectiveGroupId
    ) {
      speculativeFailureRef.current = undefined;
      setRetryTick((t) => t + 1);
    }
  }, [isGroupConfirmed, effectiveGroupId]);

  // 前のグループで失敗した変更の帯を、切り替え後のグループの画面に残さない。
  const mutationErrorGroupRef = useRef(effectiveGroupId);
  useEffect(() => {
    if (mutationErrorGroupRef.current === effectiveGroupId) return;
    mutationErrorGroupRef.current = effectiveGroupId;
    setMutationError(null);
  }, [effectiveGroupId]);

  const handleRealtimeChange = useCallback(() => {
    const fetchId = ++latestFetchRef.current;
    fetchStockItems(accessTokenRef.current, effectiveGroupId)
      .then((data) => applyFetched(fetchId, effectiveGroupId, data))
      .catch(() => {});
  }, [effectiveGroupId, applyFetched]);

  useStockItemsRealtime(handleRealtimeChange);

  // 古い一覧の表示中は、手元の書き換えで通し番号を進めると保留中の古い表示用の
  // 取得が捨てられ印が消えなくなる（#367 D3）。番号を進めずに応答をすぐ反映し
  // （印は残す）、全件を取り直して待つ。変更 API は成功しているので、取り直しの
  // 失敗は投げずに古い表示中の取得の失敗として扱う（#397 D1・D2）。
  // since は変更を送る前の appliedFetchCountRef。古い表示中は常に取り直すので
  // 使わない（#415, D1）。
  const applyMutation = async (
    update: (prev: StockItem[]) => StockItem[],
    since: number,
  ): Promise<void> => {
    if (staleActiveRef.current) {
      const groupId = effectiveGroupId;
      // グループが切り替わると取得の effect が古い表示をやめるので、ふつうは
      // applyLocal のグループの確認が扱う。これはその effect が流れるまでの短い
      // 間の守り。
      if (!groupId || groupId !== effectiveGroupIdRef.current) return;
      setItems((prev) => withOptimisticWantToBuy(update(prev)));
      const fetchId = ++latestFetchRef.current;
      try {
        applyFetched(
          fetchId,
          groupId,
          await fetchStockItems(accessTokenRef.current, groupId),
        );
      } catch (err) {
        await handleStaleRejection(err, groupId, fetchId);
      }
      return;
    }
    applyLocal(effectiveGroupId, update, since);
  };

  const handleCreate = async (
    name: string,
    category: string,
    wantToBuy: boolean,
    imageUrl: string | null,
    sourceUrl: string | null,
  ): Promise<void> => {
    // 送る前に取る。画像の更新の前では、作成の応答を待つ間の取得を見落とす（#415, D1）。
    const since = appliedFetchCountRef.current;
    const created = await createStockItem(
      { name, category, wantToBuy, sourceUrl: sourceUrl ?? undefined },
      accessToken,
      effectiveGroupId,
    );
    // 画像の更新を先に済ませてから一度だけ反映する。古い表示中の取り直しが
    // 失敗しても、画像の更新は飛ばさない。
    let final = created;
    let imageError: unknown;
    if (imageUrl) {
      try {
        final = await updateStockItem(
          created.id,
          { imageUrl },
          accessToken,
          effectiveGroupId,
        );
      } catch (err) {
        imageError = err;
      }
    }
    await applyMutation((prev) => addStockItem(prev, final), since);
    // 商品は作られているので、画像だけの失敗は投げずに帯に出す（モーダルを閉じる）。
    if (imageError !== undefined) {
      setMutationError("商品は追加しましたが、画像を設定できませんでした");
    }
  };

  const handleSave = async (name: string, category: string): Promise<void> => {
    if (!editingItem) return;
    const since = appliedFetchCountRef.current;
    // 失敗は投げ直し、モーダル側で表示する（ページの error には入れない）。
    const updated = await updateStockItem(
      editingItem.id,
      { name, category },
      accessToken,
      effectiveGroupId,
    );
    await applyMutation((prev) => replaceStockItem(prev, updated), since);
    setError(null);
  };

  const handleToggleWantToBuy = async (item: StockItem): Promise<void> => {
    if (pendingToggleIdsRef.current.has(item.id)) return;
    pendingToggleIdsRef.current.add(item.id);
    const since = appliedFetchCountRef.current;
    optimisticWantToBuyRef.current.set(item.id, !item.wantToBuy);
    setPendingToggleIds((prev) => new Set(prev).add(item.id));
    setItems((prev) =>
      prev.map((i) =>
        i.id === item.id ? { ...i, wantToBuy: !item.wantToBuy } : i,
      ),
    );
    try {
      const updated = await updateStockItem(
        item.id,
        { wantToBuy: !item.wantToBuy },
        accessToken,
        effectiveGroupId,
      );
      await applyMutation((prev) => replaceStockItem(prev, updated), since);
      optimisticWantToBuyRef.current.delete(item.id);
      setMutationError(null);
    } catch {
      optimisticWantToBuyRef.current.delete(item.id);
      setItems((prev) =>
        prev.map((i) =>
          i.id === item.id ? { ...i, wantToBuy: item.wantToBuy } : i,
        ),
      );
      setMutationError("買いたいの切り替えに失敗しました");
      // 書き戻した値は、待っている間に反映された他の端末の切り替えや、サーバーでは
      // 成功していた変更より古いことがある。通し番号に乗せて取り直し、サーバーの
      // 値で落ち着かせる（Issue #338）。保留は取り直しの完了を待たずに終える。
      const groupId = effectiveGroupId;
      if (!groupId) return;
      const fetchId = ++latestFetchRef.current;
      fetchStockItems(accessTokenRef.current, groupId)
        .then((data) => applyFetched(fetchId, groupId, data))
        .catch(() => {});
    } finally {
      pendingToggleIdsRef.current.delete(item.id);
      setPendingToggleIds((prev) => {
        const next = new Set(prev);
        next.delete(item.id);
        return next;
      });
    }
  };

  const handleDelete = (item: StockItem): void => {
    setConfirmDeleteItem(item);
  };

  const handleCancelDelete = (): void => {
    setConfirmDeleteItem(null);
  };

  const handleConfirmDelete = async (): Promise<void> => {
    if (!confirmDeleteItem) return;
    const since = appliedFetchCountRef.current;
    try {
      await deleteStockItem(
        confirmDeleteItem.id,
        accessToken,
        effectiveGroupId,
      );
      setConfirmDeleteItem(null);
      await applyMutation(
        (prev) => removeStockItem(prev, confirmDeleteItem.id),
        since,
      );
      setMutationError(null);
    } catch {
      setConfirmDeleteItem(null);
      setMutationError("削除できませんでした");
    }
  };

  const handleOpenEdit = (item: StockItem): void => {
    setEditingItem(item);
  };

  const handleCloseEdit = (): void => {
    setEditingItem(null);
  };

  const handleOpenImageEdit = (item: StockItem): void => {
    setImageEditingItem(item);
  };

  const handleImageSelect = async (imageUrl: string | null): Promise<void> => {
    if (!imageEditingItem) return;
    const since = appliedFetchCountRef.current;
    try {
      const updated = await updateStockItem(
        imageEditingItem.id,
        { imageUrl },
        accessToken,
        effectiveGroupId,
      );
      setImageEditingItem(null);
      await applyMutation((prev) => replaceStockItem(prev, updated), since);
      setMutationError(null);
    } catch {
      setImageEditingItem(null);
      setMutationError("画像を変更できませんでした");
    }
  };

  const handleRenameGroup = async (
    groupId: string,
    name: string,
  ): Promise<void> => {
    if (!accessToken || !effectiveGroupId) return;
    try {
      await updateGroupName(groupId, name, accessToken, effectiveGroupId);
      await refreshGroup();
      setMutationError(null);
    } catch {
      setMutationError("グループ名を変更できませんでした");
    }
  };

  const handleCreateNewGroup = async (name: string): Promise<void> => {
    if (!accessToken) return;
    try {
      await createGroup(name, accessToken);
      await refreshGroup();
      setMutationError(null);
    } catch {
      setMutationError("グループを作成できませんでした");
    }
  };

  const dismissMutationError = (): void => {
    setMutationError(null);
  };

  const handleCloseCreateModal = (): void => {
    setIsModalOpen(false);
    setPrefill({ name: "", imageUrl: null, sourceUrl: null });
  };

  const handleCloseImageEdit = (): void => {
    setImageEditingItem(null);
  };

  const handleExtracted = (
    name: string,
    imageUrl: string | null,
    sourceUrl: string,
  ): void => {
    setUrlModalOpen(false);
    setPrefill({ name, imageUrl, sourceUrl });
    setIsModalOpen(true);
  };

  // 所属の確定などでグループが変わった直後の描画では、古い一覧を effect が
  // 捨てる前に描いてしまわないよう、描画時点で旧グループの一覧と印を隠す。
  const snapshotDiscarded =
    isStaleShown && effectiveGroupId !== snapshotGroupId;

  return {
    items: snapshotDiscarded ? [] : items,
    staleAgeMs: snapshotDiscarded ? null : staleAgeMs,
    loading: loading || snapshotDiscarded,
    error,
    mutationError,
    dismissMutationError,
    isModalOpen,
    urlModalOpen,
    prefill,
    editingItem,
    imageEditingItem,
    confirmDeleteItem,
    handleCreate,
    handleSave,
    pendingToggleIds,
    handleToggleWantToBuy,
    handleDelete,
    handleCancelDelete,
    handleConfirmDelete,
    handleOpenEdit,
    handleCloseEdit,
    handleOpenImageEdit,
    handleCloseImageEdit,
    handleImageSelect,
    handleRenameGroup,
    handleCreateNewGroup,
    handleExtracted,
    handleCloseCreateModal,
    setIsModalOpen,
    setUrlModalOpen,
  };
}
