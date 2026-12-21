"use client";

import {
  isAuthRetryableFetchError,
  type Session,
  type User,
} from "@supabase/supabase-js";
import { useRouter } from "next/navigation";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  clearActiveGroupCookie,
  getActiveGroupCookie,
  setActiveGroupCookie,
} from "@/lib/activeGroupCookie";
import { fetchMyGroups } from "@/lib/authApi";
import { clearStockItemsPageCache } from "@/lib/stockItemsPageCache";
import { getSupabaseClient, refreshAccessToken } from "@/lib/supabaseClient";
import {
  shouldRefreshAccessToken,
  slidingRefreshMinIntervalSeconds,
} from "@/lib/tokenRefresh";
import type { GroupInfo } from "@/types/group";

const ACTIVE_GROUP_KEY = "pantry-panel:active-group-id";

// requestIdleCallback が無い環境（iOS Safari など）で、描画のあとに回すための
// 待ち時間。requestIdleCallback がある環境では、最悪でもこの時間で実行する。
const SLIDING_REFRESH_DELAY_MS = 1000;

// refreshSession() が解決しないまま実行中のフラグが立ち続けないよう、この時間を
// 過ぎたら実行中の扱いを解除する。
const SLIDING_REFRESH_STUCK_MS = 30_000;

// 描画を妨げないよう、更新を idle のあとに回す。取り消し関数を返す。
function scheduleWhenIdle(callback: () => void): () => void {
  if (typeof window.requestIdleCallback === "function") {
    const handle = window.requestIdleCallback(callback, {
      timeout: SLIDING_REFRESH_DELAY_MS * 5,
    });
    return () => window.cancelIdleCallback?.(handle);
  }
  const handle = setTimeout(callback, SLIDING_REFRESH_DELAY_MS);
  return () => clearTimeout(handle);
}

type AuthContextValue = {
  session: Session | null;
  user: User | null;
  groups: GroupInfo[];
  group: GroupInfo | null;
  initialGroupId: string | undefined;
  initialAuthenticated: boolean;
  loading: boolean;
  // 所属グループの取得が通信エラーで失敗し、所属を確定できていない間 true。
  // 推測グループ（initialGroupId）がある限り、AuthGuard は /no-group へ移さない。
  // このとき group は null のまま。書き込みは推測グループへ送られ、可否はバックエンドの
  // 所属確認で決まる（#182 以降の挙動）。拒否（403）されたら refreshGroup で取り直す。
  groupsUnconfirmed: boolean;
  // 保存したセッションはあるが、期限切れで更新が通信エラーになり、セッションを確定
  // できていない間 true（#374）。session は null のまま。推測グループ（initialGroupId）
  // がある限り、AuthGuard は保存済みの中身を出し続け、通信が戻ったら更新をやり直す。
  sessionUnconfirmed: boolean;
  signInWithGoogle: (next?: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshGroup: () => Promise<void>;
  switchGroup: (groupId: string) => void;
};

const AuthContext = createContext<AuthContextValue>({
  session: null,
  user: null,
  groups: [],
  group: null,
  initialGroupId: undefined,
  initialAuthenticated: false,
  loading: true,
  groupsUnconfirmed: false,
  sessionUnconfirmed: false,
  signInWithGoogle: async () => {},
  signOut: async () => {},
  refreshGroup: async () => {},
  switchGroup: () => {},
});

export function AuthProvider({
  children,
  initialAuthenticated = false,
  initialGroupId: initialGroupIdProp,
}: {
  children: React.ReactNode;
  initialAuthenticated?: boolean;
  initialGroupId?: string;
}) {
  const [session, setSession] = useState<Session | null>(null);
  const [user, setUser] = useState<User | null>(null);
  const [groups, setGroups] = useState<GroupInfo[]>([]);
  const [group, setGroup] = useState<GroupInfo | null>(null);
  // 初期グループIDの決定順序: (1) SSRがcookieから読んで渡した initialGroupIdProp
  // （最も正確、サーバー検証済み）(2) localStorage の同期読み取り（cookie未設定の
  // 移行期間や auth無効環境向けのフォールバック）。どちらも無ければ undefined の
  // まま、groups確定を待つ。
  const [initialGroupId, setInitialGroupId] = useState<string | undefined>(
    () =>
      initialGroupIdProp ??
      (typeof window !== "undefined"
        ? (localStorage.getItem(ACTIVE_GROUP_KEY) ?? undefined)
        : undefined),
  );
  const [loading, setLoading] = useState(true);
  const [groupsUnconfirmed, setGroupsUnconfirmed] = useState(false);
  const [sessionUnconfirmed, setSessionUnconfirmed] = useState(false);
  // 非同期の更新やり直し・acceptSession が、再描画を待たず最新の未確認を読むために ref でも持つ。
  const sessionUnconfirmedRef = useRef(false);
  // 最新の initialGroupId を loadGroups から読む（依存配列に入れて再取得を誘発しない）。
  const initialGroupIdRef = useRef(initialGroupId);
  initialGroupIdRef.current = initialGroupId;

  // Migration（D1）: cookie未設定・localStorageに既存値があるユーザーの
  // 初回訪問時、一度だけ cookie に書き写す。以降の訪問では SSR が cookie を
  // 読めるようになる。effect は空の依存配列でマウント時に一度だけ実行する。
  useEffect(() => {
    if (typeof window === "undefined") return;
    if (getActiveGroupCookie() !== undefined) return;
    const legacy = localStorage.getItem(ACTIVE_GROUP_KEY);
    if (legacy) setActiveGroupCookie(legacy);
  }, []);

  // 直近に groups を取得したアクセストークン。起動時に getSession と
  // onAuthStateChange(INITIAL_SESSION/SIGNED_IN/TOKEN_REFRESHED) が同じ
  // トークンで重複発火しても /api/groups/me を 1 回に抑えるためのガード。
  const loadedTokenRef = useRef<string | null>(null);
  const router = useRouter();

  // loadGroups の呼び出しごとの連番。古い応答（古いトークンの失敗など）が、
  // 新しい取得の結果を上書きしないよう捨てる。サインアウトでも進めて、実行中の
  // 取得を無効にする。
  const loadSeqRef = useRef(0);

  const applyGroups = useCallback((gs: GroupInfo[]) => {
    // 推測グループ（cookie / 保存済み HTML のグループ）が所属に無いと分かったら、
    // 脱退済みのグループの一覧を次回起動で一瞬出さないよう保存済みの一覧を消す。
    const guess = initialGroupIdRef.current;
    if (guess && !gs.some((g) => g.groupId === guess)) {
      void clearStockItemsPageCache();
    }
    setGroups(gs);
    // cookie を localStorage より優先する（D1: 読み取りの正はcookieに一本化する）。
    // cookie は SSRが読んだ値と同じ発生源であり、複数タブ・複数デバイスでの
    // 書き込み順序次第で localStorage と食い違いうる localStorage単独読みより
    // 信頼できる。cookie未設定（移行期間・auth無効環境）の場合のみ
    // localStorage にフォールバックする。
    const savedId =
      typeof window !== "undefined"
        ? (getActiveGroupCookie() ?? localStorage.getItem(ACTIVE_GROUP_KEY))
        : null;
    const active = gs.find((g) => g.groupId === savedId) ?? gs[0] ?? null;
    setGroup(active);
    // initialGroupId は常に確定状態と同期させる（signOut/switchGroup と同様、
    // Decision 5）。ここでズレると、group が null になった後の effectiveGroupId
    // （group が null のとき initialGroupId にフォールバックする）が、もう
    // 存在しない/所属していないグループの id を指し続けてしまう。
    setInitialGroupId(active?.groupId ?? undefined);
    if (active && typeof window !== "undefined") {
      localStorage.setItem(ACTIVE_GROUP_KEY, active.groupId);
      setActiveGroupCookie(active.groupId);
    }
  }, []);

  const loadGroups = useCallback(
    async (accessToken: string, options?: { force?: boolean }) => {
      // ガードは await の前に同期的に立てる。getSession と
      // onAuthStateChange がほぼ同時に発火しても二重 fetch しないため。
      if (!options?.force && loadedTokenRef.current === accessToken) return;
      loadedTokenRef.current = accessToken;
      const seq = ++loadSeqRef.current;
      // 403/404 は authApi が [] を返す（本当の所属なし）。それ以外の例外（圏外・
      // 5xx）は「所属なし」ではなく「未確定」。推測グループがあれば group を null に
      // 倒す applyGroups を呼ばず、推測のまま表示を続ける。本当に所属が無ければ
      // 在庫取得が 403 になり、既存の仕組みで保存済み一覧が消える。
      let gs: GroupInfo[] | null;
      try {
        gs = await fetchMyGroups(accessToken);
      } catch {
        gs = null;
      }
      if (seq !== loadSeqRef.current) return;
      // 推測グループの判定は AuthGuard と同じ真偽値（空文字は推測なし）。
      if (gs === null && initialGroupIdRef.current) {
        // 同じトークンでの再取得（online など）を許す。
        loadedTokenRef.current = null;
        setGroupsUnconfirmed(true);
      } else {
        setGroupsUnconfirmed(false);
        applyGroups(gs ?? []);
      }
      // groups が確定してから loading を解除する。dedup の早期 return より後に
      // あるため、同一トークンの重複呼び出しは loading を倒さない（実 fetch のみ）。
      setLoading(false);
    },
    [applyGroups],
  );

  // セッションが入ったとき（TOKEN_REFRESHED / SIGNED_IN / 読み直し）の共通処理。
  // 未確認から入るときは loading を true に戻してから未確認を解く。未確認の間は
  // loading=false なので、そのままだと所属の取得前に session && !group になり、
  // AuthGuard が /no-group へ移してしまう。loadGroups が所属を反映して loading を解く。
  const acceptSession = useCallback(
    (s: Session) => {
      if (sessionUnconfirmedRef.current) {
        setLoading(true);
        sessionUnconfirmedRef.current = false;
        setSessionUnconfirmed(false);
      }
      setSession(s);
      setUser(s.user ?? null);
      // loadGroups が applyGroups 後に loading を解除する。
      loadGroups(s.access_token);
    },
    [loadGroups],
  );

  useEffect(() => {
    let cancelled = false;
    getSupabaseClient().then((client) => {
      if (cancelled) return;
      if (!client) {
        setLoading(false);
        return;
      }
      client.auth.getSession().then(({ data: { session: s }, error }) => {
        if (cancelled) return;
        if (s) {
          acceptSession(s);
          return;
        }
        setSession(null);
        setUser(null);
        // 期限切れで更新が通信エラーだった（保存したセッションは残っている）。
        // セッションなしとは扱わず、未確認として保存済みの中身を出す。
        if (isAuthRetryableFetchError(error)) {
          sessionUnconfirmedRef.current = true;
          setSessionUnconfirmed(true);
        }
        setLoading(false);
      });
    });
    return () => {
      cancelled = true;
    };
  }, [acceptSession]);

  useEffect(() => {
    let cancelled = false;
    let sub: { unsubscribe: () => void } | undefined;
    getSupabaseClient().then((client) => {
      if (cancelled || !client) return;
      sub = client.auth.onAuthStateChange((event, s) => {
        if (s) {
          // セッションありの場合は loadGroups が applyGroups 後に loading を解除する。
          // ここで無条件に setLoading(false) すると group=null のまま loading が
          // 倒れ、AuthGuard が起動時の group 取得待ち中に誤って /no-group へ飛ばす。
          acceptSession(s);
        } else {
          // INITIAL_SESSION(null) は起動時の getSession() の結果より先に届く
          // （auth-js 2.120.0 で確認）。null の扱い（セッションなし / 未確認）は
          // getSession() の結果が決めるので、ここでは何もしない。消してしまうと、
          // 両者の間に描画が入ったとき「ログインが必要です」が一瞬出る。
          // SIGNED_OUT は全部消し、未確認も解く。
          if (event === "INITIAL_SESSION") return;
          sessionUnconfirmedRef.current = false;
          setSessionUnconfirmed(false);
          setSession(null);
          setUser(null);
          loadedTokenRef.current = null;
          loadSeqRef.current++;
          setGroups([]);
          setGroup(null);
          setGroupsUnconfirmed(false);
          setLoading(false);
        }
      }).data.subscription;
    });
    return () => {
      cancelled = true;
      sub?.unsubscribe();
    };
  }, [acceptSession]);

  // セッションを確定できていない間、通信が戻ったか画面が表示に戻ったら、トークンの
  // 更新をやり直す（同時に 2 本は走らせない）。通った場合、通常は TOKEN_REFRESHED が
  // 届いて acceptSession が走る。届かなければ（別タブが先に更新した場合など）
  // 保存されたセッションを読み直す。拒否されたら未確認を解き、ログインが必要な表示にする。
  useEffect(() => {
    if (!sessionUnconfirmed) return;
    let cancelled = false;
    let inFlight = false;
    const retry = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await refreshAccessToken();
        if (cancelled || !sessionUnconfirmedRef.current) return;
        if (result.kind === "refreshed") {
          const client = await getSupabaseClient();
          const { data } = (await client?.auth.getSession()) ?? {
            data: { session: null },
          };
          if (cancelled || !sessionUnconfirmedRef.current) return;
          if (data.session) acceptSession(data.session);
        } else if (result.kind === "denied") {
          sessionUnconfirmedRef.current = false;
          setSessionUnconfirmed(false);
        }
      } finally {
        inFlight = false;
      }
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") void retry();
    };
    const onOnline = () => void retry();
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      cancelled = true;
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [sessionUnconfirmed, acceptSession]);

  const accessTokenForGroups = session?.access_token;
  // 圏外で所属を確定できなかったとき、通信が戻ったか画面が表示に戻ったら、
  // 取り直して確定させる。
  useEffect(() => {
    if (!groupsUnconfirmed || !accessTokenForGroups) return;
    const reload = () => {
      void loadGroups(accessTokenForGroups, { force: true });
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") reload();
    };
    window.addEventListener("online", reload);
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      window.removeEventListener("online", reload);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [groupsUnconfirmed, accessTokenForGroups, loadGroups]);

  // スライディング更新（sliding-refresh-skip-middleware design.md D5）。
  // アクセストークンの発行から有効期限の半分以上たっていれば、描画のあとに
  // 裏で refreshSession() を呼ぶ。毎日開いていれば、期限切れの経路（SSR が
  // 在庫を取得できない）を通らなくなる。契機は、セッションが確定したとき
  // （起動時・トークンの差し替え時）と、画面が表示に戻ったとき。セッションが
  // あるときだけ判定する（一時障害でセッションが null になった場合の再試行は
  // 再読み込みに任せる）。成功すると onAuthStateChange(TOKEN_REFRESHED) が
  // 届き、既存の処理がセッションを差し替える。失敗は supabase-js が状態を
  // 管理し、次の契機で再試行されるので握りつぶす。
  //
  // 端末の時計が寿命の半分以上進んでいると、発行直後のトークンも「半分過ぎ」と
  // 判定され、更新→TOKEN_REFRESHED→更新…とループしうる。そこで、更新が成功した
  // 時刻（端末の時計）を持ち、そこから最低間隔（寿命の半分、最低 10 分）が経つ
  // までは再実行しない。失敗は記録しない（次の契機で再試行する）。
  const slidingRefreshStartedAtRef = useRef<number | null>(null);
  const slidingRefreshSucceededAtRef = useRef<number | null>(null);
  const accessToken = session?.access_token;
  useEffect(() => {
    if (!accessToken) return;
    let cancelScheduled: (() => void) | null = null;

    const canRefreshNow = () => {
      const nowMs = Date.now();
      const startedAt = slidingRefreshStartedAtRef.current;
      if (startedAt !== null && nowMs - startedAt < SLIDING_REFRESH_STUCK_MS) {
        return false;
      }
      const succeededAt = slidingRefreshSucceededAtRef.current;
      if (
        succeededAt !== null &&
        nowMs - succeededAt <
          slidingRefreshMinIntervalSeconds(accessToken) * 1000
      ) {
        return false;
      }
      return shouldRefreshAccessToken(accessToken, nowMs / 1000);
    };
    const refreshIfNeeded = () => {
      cancelScheduled = null;
      if (!canRefreshNow()) return;
      const startedAt = Date.now();
      slidingRefreshStartedAtRef.current = startedAt;
      getSupabaseClient()
        .then((client) => client?.auth.refreshSession())
        .then((result) => {
          if (result && !result.error) {
            slidingRefreshSucceededAtRef.current = Date.now();
          }
        })
        .catch(() => {})
        .finally(() => {
          // 後から始まった更新の実行中フラグを消さない
          if (slidingRefreshStartedAtRef.current === startedAt) {
            slidingRefreshStartedAtRef.current = null;
          }
        });
    };
    const schedule = () => {
      if (cancelScheduled || !canRefreshNow()) return;
      cancelScheduled = scheduleWhenIdle(refreshIfNeeded);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") schedule();
    };

    schedule();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      cancelScheduled?.();
    };
  }, [accessToken]);

  const signInWithGoogle = async (next?: string) => {
    // OAuth 後は /auth/callback から /stock-items へ直接移り、そのナビゲーションに
    // Service Worker が保存済みの HTML で即答する。前のユーザーの一覧を出さない
    // ため、OAuth へ移る前に消す。
    await clearStockItemsPageCache();
    const client = await getSupabaseClient();
    if (!client) return;
    const destination = next ?? "/stock-items";
    const origin = typeof window !== "undefined" ? window.location.origin : "";
    await client.auth.signInWithOAuth({
      provider: "google",
      options: {
        redirectTo: `${origin}/auth/callback?next=${encodeURIComponent(destination)}`,
      },
    });
  };

  const signOut = async () => {
    await clearStockItemsPageCache();
    const client = await getSupabaseClient();
    if (!client) return;
    await client.auth.signOut();
    loadedTokenRef.current = null;
    loadSeqRef.current++;
    setSession(null);
    setUser(null);
    setGroups([]);
    setGroup(null);
    setGroupsUnconfirmed(false);
    sessionUnconfirmedRef.current = false;
    setSessionUnconfirmed(false);
    setInitialGroupId(undefined);
    if (typeof window !== "undefined") {
      localStorage.removeItem(ACTIVE_GROUP_KEY);
      clearActiveGroupCookie();
    }
    // signOut() はユーザーの明示的な操作であり、middleware が拾える「保護ルートへの
    // ナビゲーション」を伴わないため、ここで明示的に /login へ遷移させる
    // （middleware は未ログイン状態でのナビゲーション発生時のみ /login へ飛ばす。
    // signOut 自体はナビゲーションを起こさないため、放置すると保護ルート上に
    // session=null のまま留まり、AuthGuard が children を描画しない空白画面になる）。
    // push ではなく replace: sign-out は明示的・終端的な操作であり、履歴に
    // 保護ルートを残すと Back 押下で Router Cache から即座に復元され
    // （新規リクエストが発生せず middleware が走らない）、この修正が防ごうと
    // している「session=null のまま保護ルートに留まる」状態を Back 一回で
    // 再現してしまうため。
    router.replace("/login");
  };

  const refreshGroup = useCallback(async () => {
    if (!session) return;
    // 同じトークンでもグループの作成/改名後は強制再取得する。
    await loadGroups(session.access_token, { force: true });
  }, [session, loadGroups]);

  const switchGroup = useCallback(
    (groupId: string) => {
      const target = groups.find((g) => g.groupId === groupId);
      if (!target) return;
      void clearStockItemsPageCache();
      setGroup(target);
      setInitialGroupId(groupId);
      if (typeof window !== "undefined") {
        localStorage.setItem(ACTIVE_GROUP_KEY, groupId);
        setActiveGroupCookie(groupId);
      }
    },
    [groups],
  );

  return (
    <AuthContext.Provider
      value={{
        session,
        user,
        groups,
        group,
        initialGroupId,
        initialAuthenticated,
        loading,
        groupsUnconfirmed,
        sessionUnconfirmed,
        signInWithGoogle,
        signOut,
        refreshGroup,
        switchGroup,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  return useContext(AuthContext);
}
