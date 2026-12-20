import { stringToBase64URL } from "@supabase/ssr";
import { AuthRetryableFetchError } from "@supabase/supabase-js";
import { act, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GroupInfo } from "@/types/group";
import { AuthProvider, useAuth } from "./AuthContext";

// Supabase client のモック
const mockGetSession = vi.fn();
const mockOnAuthStateChange = vi.fn();
const mockSignInWithOAuth = vi.fn();
const mockSignOut = vi.fn();
const mockRefreshSession = vi.fn();
const mockClient = {
  auth: {
    getSession: mockGetSession,
    onAuthStateChange: mockOnAuthStateChange,
    signInWithOAuth: mockSignInWithOAuth,
    signOut: mockSignOut,
    refreshSession: mockRefreshSession,
  },
};

vi.mock("@/lib/supabaseClient", () => ({
  getSupabaseClient: vi.fn(),
}));

vi.mock("@/lib/authApi", () => ({
  fetchMyGroups: vi.fn(),
}));

// signOut() が /login へ遷移させる (K-4 リグレッション対応)。AuthGuard.test.tsx と
// 同じパターンで next/navigation の useRouter をモックする。
vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

import { useRouter } from "next/navigation";
import {
  clearActiveGroupCookie,
  setActiveGroupCookie,
} from "@/lib/activeGroupCookie";
import { fetchMyGroups } from "@/lib/authApi";
import { getSupabaseClient } from "@/lib/supabaseClient";
import {
  createFakeCacheStorageWithSavedStockItems,
  type FakeCacheStorage,
} from "@/test-utils/fakeCacheStorage";

const mockPush = vi.fn();
const mockReplace = vi.fn();

function TestConsumer() {
  const { session, group, groups, loading, switchGroup } = useAuth();
  if (loading) return <span>loading</span>;
  return (
    <span>
      {session ? "authenticated" : "anonymous"}
      {group ? `:${group.name}` : ":no-group"}
      {groups.length > 1 && (
        <button type="button" onClick={() => switchGroup(groups[1].groupId)}>
          switch
        </button>
      )}
    </span>
  );
}

type AuthContextHandle = { refreshGroup: () => Promise<void> };

type SignInCaptureHandle = {
  signInWithGoogle: (next?: string) => Promise<void>;
};

function SignInCapture({
  onReady,
}: {
  onReady: (handle: SignInCaptureHandle) => void;
}) {
  const { signInWithGoogle } = useAuth();
  onReady({ signInWithGoogle });
  return null;
}

function RefreshCapture({
  onReady,
}: {
  onReady: (handle: AuthContextHandle) => void;
}) {
  const { refreshGroup } = useAuth();
  onReady({ refreshGroup });
  return null;
}

type InitialGroupCaptureHandle = {
  initialGroupId: string | undefined;
  groups: GroupInfo[];
  signOut: () => Promise<void>;
  switchGroup: (groupId: string) => void;
};

function InitialGroupCapture({
  onReady,
}: {
  onReady: (handle: InitialGroupCaptureHandle) => void;
}) {
  const { initialGroupId, groups, signOut, switchGroup } = useAuth();
  onReady({ initialGroupId, groups, signOut, switchGroup });
  return null;
}

function InitialAuthenticatedCapture({
  onReady,
}: {
  onReady: (initialAuthenticated: boolean) => void;
}) {
  onReady(useAuth().initialAuthenticated);
  return null;
}

function renderWithAuth() {
  return render(
    <AuthProvider>
      <TestConsumer />
    </AuthProvider>,
  );
}

beforeEach(() => {
  vi.mocked(getSupabaseClient).mockResolvedValue(mockClient as never);
  mockOnAuthStateChange.mockReturnValue({
    data: { subscription: { unsubscribe: vi.fn() } },
  });
  vi.mocked(useRouter).mockReturnValue({
    push: mockPush,
    replace: mockReplace,
  } as never);
  localStorage.clear();
  clearActiveGroupCookie();
});

afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  clearActiveGroupCookie();
});

// resolve/reject を外部から任意タイミングで発火できる Promise。
// getSupabaseClient() / getSession() の到着順序を制御するテストで使う
// (testing.md 2026-09-01 の基準: 到着順序を deferred 相当のヘルパーで書く)。
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

// マイクロタスクキューを確実にフラッシュする(setTimeout はマイクロタスクの後に実行される)。
const flushPromises = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("AuthContext", () => {
  it("Supabase 未設定のとき loading=false・session=null で即時完了する", async () => {
    vi.mocked(getSupabaseClient).mockResolvedValue(null);
    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("anonymous:no-group")).toBeInTheDocument(),
    );
  });

  it("セッションがないとき anonymous を表示する", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("anonymous:no-group")).toBeInTheDocument(),
    );
  });

  it("セッションがあるときグループ情報を取得して表示する", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);
    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );
    expect(fetchMyGroups).toHaveBeenCalledWith("tok");
  });

  // 回帰の確認（sliding-refresh-skip-middleware e2e-design.md S-8）。変更の前後
  // どちらでも green: 一時障害で getSession() がセッション無しで解決しても、
  // AuthContext は /login へ遷移させない（遷移は middleware / リダイレクト規則・
  // AuthGuard の担当）。スライディング更新を足すときに遷移を混ぜないための確認。
  it("getSession が一時障害（retryable）でセッション無しで解決しても /login へ遷移しない", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: null },
      error: new AuthRetryableFetchError("network", 0),
    });
    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("anonymous:no-group")).toBeInTheDocument(),
    );
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it("グループ未所属のとき no-group を表示する", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([]);
    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("authenticated:no-group")).toBeInTheDocument(),
    );
  });

  it("onAuthStateChange でセッション更新時にグループを再取得する", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    let stateCallback: (event: string, session: unknown) => void = () => {};
    mockOnAuthStateChange.mockImplementation((cb) => {
      stateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "member" },
    ]);

    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("anonymous:no-group")).toBeInTheDocument(),
    );

    // SIGNED_IN イベントをシミュレート
    act(() => {
      stateCallback("SIGNED_IN", { access_token: "tok2", user: { id: "u1" } });
    });

    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );
  });

  it("switchGroup updates active group and saves to localStorage", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
      { groupId: "g2", name: "実家", role: "member" },
    ]);

    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );

    act(() => {
      screen.getByRole("button", { name: "switch" }).click();
    });

    await waitFor(() =>
      expect(screen.getByText("authenticated:実家")).toBeInTheDocument(),
    );

    expect(localStorage.getItem("pantry-panel:active-group-id")).toBe("g2");
  });

  it("初期ロードで getSession と INITIAL_SESSION が同じトークンを返しても groups 取得は 1 回だけ", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    let stateCallback: (event: string, session: unknown) => void = () => {};
    mockOnAuthStateChange.mockImplementation((cb) => {
      stateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);

    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );

    // onAuthStateChange が起動時に発する一連のイベント（INITIAL_SESSION →
    // SIGNED_IN → TOKEN_REFRESHED）は同じトークンを運ぶ。getSession 経路と
    // 合わせても fetchMyGroups は 1 回だけであるべき。
    act(() => {
      stateCallback("INITIAL_SESSION", session);
      stateCallback("SIGNED_IN", session);
      stateCallback("TOKEN_REFRESHED", session);
    });

    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );
    expect(fetchMyGroups).toHaveBeenCalledTimes(1);
  });

  it("Supabase 未設定でも loading=false になる", async () => {
    vi.mocked(getSupabaseClient).mockResolvedValue(null);
    renderWithAuth();
    // loading フォールバックが消えて中身が描画されること
    await waitFor(() =>
      expect(screen.queryByText("loading")).not.toBeInTheDocument(),
    );
    expect(fetchMyGroups).not.toHaveBeenCalled();
  });

  it("refreshGroup は同じトークンでも groups を再取得する", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);

    let captured: AuthContextHandle | null = null;
    render(
      <AuthProvider>
        <RefreshCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    await waitFor(() => expect(fetchMyGroups).toHaveBeenCalledTimes(1));

    await act(async () => {
      await captured?.refreshGroup();
    });

    // dedup ガードがあっても refreshGroup は強制再取得する
    expect(fetchMyGroups).toHaveBeenCalledTimes(2);
  });

  it("起動時、永続セッション復元中は groups 解決まで loading=true を維持する（早期 no-group 取りこぼし防止）", async () => {
    // getSession は永続セッションを返す（null ではない）。これが本リグレッションの肝。
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });

    // fetchMyGroups を手動制御の deferred にして、解決前に loading を観測する。
    let resolveGroups: (gs: GroupInfo[]) => void = () => {};
    vi.mocked(fetchMyGroups).mockReturnValue(
      new Promise<GroupInfo[]>((resolve) => {
        resolveGroups = resolve;
      }),
    );

    let stateCallback: (event: string, session: unknown) => void = () => {};
    mockOnAuthStateChange.mockImplementation((cb) => {
      stateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });

    renderWithAuth();

    // getSession が解決し loadGroups が起動するのを待つ。
    await waitFor(() => expect(fetchMyGroups).toHaveBeenCalledTimes(1));

    // INITIAL_SESSION が fetch 進行中に発火（同一トークン → dedup される）。
    // 修正前はここで onAuthStateChange の無条件 setLoading(false) が走り、
    // group=null のまま loading が false になって AuthGuard が誤って /no-group へ飛ばす。
    act(() => {
      stateCallback("INITIAL_SESSION", session);
    });

    // groups 未解決の間は loading=true を維持していること（= no-group 表示を出さない）。
    expect(screen.getByText("loading")).toBeInTheDocument();
    expect(
      screen.queryByText("authenticated:no-group"),
    ).not.toBeInTheDocument();

    // groups が解決したら通常通り表示される。
    await act(async () => {
      resolveGroups([{ groupId: "g1", name: "我が家", role: "owner" }]);
    });
    await waitFor(() =>
      expect(screen.getByText("authenticated:我が家")).toBeInTheDocument(),
    );
    expect(fetchMyGroups).toHaveBeenCalledTimes(1);
  });

  it("localStorage に保存された active group id を復元する", async () => {
    localStorage.setItem("pantry-panel:active-group-id", "g2");
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
      { groupId: "g2", name: "実家", role: "member" },
    ]);

    renderWithAuth();
    await waitFor(() =>
      expect(screen.getByText("authenticated:実家")).toBeInTheDocument(),
    );
  });

  it("mount 時、SSR initialGroupId が未指定なら localStorage の active group id に同期的にフォールバックする", () => {
    localStorage.setItem("pantry-panel:active-group-id", "cached-g1");
    vi.mocked(getSupabaseClient).mockResolvedValue(null);

    // 最新値だけを上書きする `let captured` だと、useEffect 実装でも act() 内で
    // 効果が解決済みになり最終値が一致してしまい退行を検出できない。
    // すべての onReady 呼び出しを記録し、FIRST render の値を検証することで
    // 「初回レンダーで既に値がある」＝lazy initializer であることを保証する。
    const calls: InitialGroupCaptureHandle[] = [];
    render(
      // initialGroupId={undefined}: SSR が cookie を渡さなかった（cookie未設定の
      // 移行期間など）ケースを明示的に再現し、localStorage フォールバックを検証する。
      <AuthProvider initialGroupId={undefined}>
        <InitialGroupCapture onReady={(h) => calls.push(h)} />
      </AuthProvider>,
    );

    // render() 直後（await/waitFor なし）で、かつ最初の呼び出し（calls[0]）が
    // 既に値を持っていることが lazy initializer 実装の根拠。
    // useEffect 実装なら calls[0].initialGroupId は undefined になるはず。
    expect(calls[0]?.initialGroupId).toBe("cached-g1");
  });

  it("signOut は initialGroupId を undefined にリセットし、active-group cookie もクリアする", async () => {
    localStorage.setItem("pantry-panel:active-group-id", "g1");
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);

    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    expect((captured as InitialGroupCaptureHandle | null)?.initialGroupId).toBe(
      "g1",
    );
    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(1),
    );
    expect(document.cookie).toContain("pantry-panel-active-group=g1");

    await act(async () => {
      await (captured as InitialGroupCaptureHandle | null)?.signOut();
    });

    expect(
      (captured as InitialGroupCaptureHandle | null)?.initialGroupId,
    ).toBeUndefined();
    expect(document.cookie).not.toContain("pantry-panel-active-group=g1");
  });

  // K-4 リグレッション対応: middleware は「未ログイン状態でのナビゲーション」しか
  // 拾えないため、signOut() 自体がナビゲーションを発生させないと保護ルート上に
  // session=null のまま留まってしまう (frontend/e2e/stock-items.spec.ts K-4)。
  // push ではなく replace を使う: 履歴に保護ルートを残すと Back 押下で
  // Router Cache から即座に復元され（新規リクエストが発生せず middleware が
  // 走らない）、同じ空白画面バグを Back 一回で再現してしまうため。
  it("signOut は /login へ遷移させる（履歴を残さない replace）", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);

    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(1),
    );

    expect(mockReplace).not.toHaveBeenCalled();

    await act(async () => {
      await (captured as InitialGroupCaptureHandle | null)?.signOut();
    });

    expect(mockReplace).toHaveBeenCalledWith("/login");
    expect(mockPush).not.toHaveBeenCalled();
  });

  it("switchGroup は initialGroupId を新しい groupId に更新する", async () => {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
      { groupId: "g2", name: "実家", role: "member" },
    ]);

    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(2),
    );
    // applyGroups は確定した active group と initialGroupId を同期させる
    // （Decision 5）。savedId が無いのでフォールバック先の gs[0]（"g1"）が
    // active になり、initialGroupId もそれに合わせて "g1" になる。
    expect((captured as InitialGroupCaptureHandle | null)?.initialGroupId).toBe(
      "g1",
    );

    act(() => {
      (captured as InitialGroupCaptureHandle | null)?.switchGroup("g2");
    });

    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.initialGroupId,
      ).toBe("g2"),
    );
  });

  it("groups確定時、cookie と localStorage が食い違う場合は cookie を優先する（D1）", async () => {
    setActiveGroupCookie("g2");
    localStorage.setItem("pantry-panel:active-group-id", "g1");
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
      { groupId: "g2", name: "実家", role: "member" },
    ]);

    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(2),
    );
    expect((captured as InitialGroupCaptureHandle | null)?.initialGroupId).toBe(
      "g2",
    );
  });

  it("initialAuthenticated=true を渡すと session 解決前でも AuthGuard 判定用の initialAuthenticated が true になる", () => {
    let captured: boolean | undefined;
    render(
      <AuthProvider initialAuthenticated initialGroupId={undefined}>
        <InitialAuthenticatedCapture
          onReady={(value) => {
            captured = value;
          }}
        />
      </AuthProvider>,
    );
    expect(captured).toBe(true);
  });

  it("initialGroupId を渡すと context の initialGroupId に反映される", () => {
    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider initialAuthenticated={false} initialGroupId="ssr-group-1">
        <InitialGroupCapture
          onReady={(handle) => {
            captured = handle;
          }}
        />
      </AuthProvider>,
    );
    expect((captured as InitialGroupCaptureHandle | null)?.initialGroupId).toBe(
      "ssr-group-1",
    );
  });

  it("switchGroup は active group cookie も書き込む", async () => {
    const groups: GroupInfo[] = [
      { groupId: "g1", name: "家1", role: "owner" },
      { groupId: "g2", name: "家2", role: "owner" },
    ];
    // switchGroup は groups 内に groupId が見つからないと no-op になる
    // （既存の guard、本タスクの対象外）ため、groups が確定するまで待つ必要が
    // ある。そのため session=null ではなく実セッションで fetchMyGroups を
    // 発火させる。
    const session = { access_token: "tok", user: { id: "u1" } };
    vi.mocked(getSupabaseClient).mockResolvedValue(mockClient as never);
    mockGetSession.mockResolvedValue({ data: { session } });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });
    vi.mocked(fetchMyGroups).mockResolvedValue(groups);

    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider initialAuthenticated={false} initialGroupId={undefined}>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(2),
    );

    act(() => {
      (captured as InitialGroupCaptureHandle | null)?.switchGroup("g2");
    });

    expect(document.cookie).toContain("pantry-panel-active-group=g2");
  });

  it("マウント時、cookie未設定・localStorageに既存値がある場合は一度だけcookieへ移行する", async () => {
    localStorage.setItem("pantry-panel:active-group-id", "legacy-group");
    vi.mocked(getSupabaseClient).mockResolvedValue(mockClient as never);
    mockGetSession.mockResolvedValue({ data: { session: null } });
    mockOnAuthStateChange.mockReturnValue({
      data: { subscription: { unsubscribe: vi.fn() } },
    });

    render(
      <AuthProvider initialAuthenticated={false} initialGroupId={undefined}>
        <span>child</span>
      </AuthProvider>,
    );

    await waitFor(() =>
      expect(document.cookie).toContain(
        "pantry-panel-active-group=legacy-group",
      ),
    );
  });

  describe("signInWithGoogle", () => {
    const originalLocation = window.location;

    beforeEach(() => {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: { ...originalLocation, origin: "https://app.example.com" },
      });
      mockGetSession.mockResolvedValue({ data: { session: null } });
    });

    afterEach(() => {
      Object.defineProperty(window, "location", {
        configurable: true,
        value: originalLocation,
      });
    });

    it("next 省略時は /stock-items を最終目的地として /auth/callback へ redirectTo する", async () => {
      let captured: SignInCaptureHandle | null = null;
      render(
        <AuthProvider>
          <SignInCapture onReady={(h) => (captured = h)} />
        </AuthProvider>,
      );

      await act(async () => {
        await (captured as SignInCaptureHandle | null)?.signInWithGoogle();
      });

      expect(mockSignInWithOAuth).toHaveBeenCalledWith({
        provider: "google",
        options: {
          redirectTo:
            "https://app.example.com/auth/callback?next=%2Fstock-items",
        },
      });
    });

    it("next 指定時はその値を最終目的地として /auth/callback へ redirectTo する", async () => {
      let captured: SignInCaptureHandle | null = null;
      render(
        <AuthProvider>
          <SignInCapture onReady={(h) => (captured = h)} />
        </AuthProvider>,
      );

      await act(async () => {
        await (captured as SignInCaptureHandle | null)?.signInWithGoogle(
          "/join?token=abc",
        );
      });

      expect(mockSignInWithOAuth).toHaveBeenCalledWith({
        provider: "google",
        options: {
          redirectTo:
            "https://app.example.com/auth/callback?next=%2Fjoin%3Ftoken%3Dabc",
        },
      });
    });
  });

  describe("getSupabaseClient() 非同期化後の到着順序(cancel ガード)", () => {
    it("getSession effect: unmount が getSupabaseClient resolve より先だと、resolve後もgetSessionを呼ばない", async () => {
      const clientDeferred = deferred<typeof mockClient | null>();
      vi.mocked(getSupabaseClient).mockReturnValue(
        clientDeferred.promise as never,
      );

      const { unmount } = renderWithAuth();
      unmount();

      await act(async () => {
        clientDeferred.resolve(mockClient as never);
        await flushPromises();
      });

      expect(mockGetSession).not.toHaveBeenCalled();
    });

    it("getSession effect: getSupabaseClient resolve が unmount より先だと、getSession resolve後もsetSession/loadGroupsが呼ばれない", async () => {
      const sessionDeferred = deferred<{
        data: { session: { access_token: string; user: { id: string } } };
      }>();
      mockGetSession.mockReturnValue(sessionDeferred.promise);

      const { unmount } = renderWithAuth();
      await waitFor(() => expect(mockGetSession).toHaveBeenCalled());

      unmount();

      await act(async () => {
        sessionDeferred.resolve({
          data: { session: { access_token: "tok", user: { id: "u1" } } },
        });
        await flushPromises();
      });

      // cancelled ガードが効いていれば、unmount 後に session が届いても
      // loadGroups(→fetchMyGroups) は呼ばれない。
      expect(fetchMyGroups).not.toHaveBeenCalled();
    });

    it("onAuthStateChange effect: unmount が getSupabaseClient resolve より先だと、sub は未確定のまま安全にcleanupされる", async () => {
      const clientDeferred = deferred<typeof mockClient | null>();
      vi.mocked(getSupabaseClient).mockReturnValue(
        clientDeferred.promise as never,
      );

      const { unmount } = renderWithAuth();
      expect(() => unmount()).not.toThrow();

      await act(async () => {
        clientDeferred.resolve(mockClient as never);
        await flushPromises();
      });

      // cancelled ガードが効いていれば、unmount 後に client が解決しても
      // onAuthStateChange 自体を呼ばない(=購読を新設しない)。
      expect(mockOnAuthStateChange).not.toHaveBeenCalled();
    });

    it("onAuthStateChange effect: getSupabaseClient resolve が unmount より先だと、unmount時にunsubscribeが呼ばれる", async () => {
      const unsubscribe = vi.fn();
      mockOnAuthStateChange.mockReturnValue({
        data: { subscription: { unsubscribe } },
      });
      mockGetSession.mockResolvedValue({ data: { session: null } });

      const { unmount } = renderWithAuth();
      await waitFor(() => expect(mockOnAuthStateChange).toHaveBeenCalled());

      unmount();

      expect(unsubscribe).toHaveBeenCalledTimes(1);
    });

    it("resolve後に mount→unmount→remount しても、各々の購読が正しくunsubscribeされる", async () => {
      const unsubscribe1 = vi.fn();
      const unsubscribe2 = vi.fn();
      mockOnAuthStateChange
        .mockReturnValueOnce({
          data: { subscription: { unsubscribe: unsubscribe1 } },
        })
        .mockReturnValueOnce({
          data: { subscription: { unsubscribe: unsubscribe2 } },
        });
      mockGetSession.mockResolvedValue({ data: { session: null } });

      const { unmount } = renderWithAuth();
      await waitFor(() =>
        expect(mockOnAuthStateChange).toHaveBeenCalledTimes(1),
      );

      // client resolve 後に unmount → 再 mount。
      unmount();
      expect(unsubscribe1).toHaveBeenCalledTimes(1);

      renderWithAuth();
      await waitFor(() =>
        expect(mockOnAuthStateChange).toHaveBeenCalledTimes(2),
      );

      // 最初の mount 由来の購読は既に unsubscribe 済みであり、
      // 2回目の mount 由来の購読とは別物として扱われている(重複購読なし)。
      expect(unsubscribe2).not.toHaveBeenCalled();
    });

    it("StrictMode の2重マウント(mount→cleanup→remount が client resolve 前に同期的に起きる)でも購読が重複しない", async () => {
      // StrictMode の開発時2重実行は、getSupabaseClient() の Promise が
      // resolve するより前に mount → cleanup → 再 mount が同期的に走る。
      // この時点では `sub` がまだ未確定のため、`sub?.unsubscribe()` は
      // 何もできない。二重購読を防いでいるのは純粋に `cancelled` ガード
      // (`if (cancelled || !client) return;`)だけである、という前提を検証する。
      const clientDeferred = deferred<typeof mockClient | null>();
      vi.mocked(getSupabaseClient).mockReturnValue(
        clientDeferred.promise as never,
      );
      mockGetSession.mockResolvedValue({ data: { session: null } });
      mockOnAuthStateChange.mockImplementation(() => ({
        data: { subscription: { unsubscribe: vi.fn() } },
      }));

      // client promise が resolve する前に mount → unmount → remount。
      const first = renderWithAuth();
      first.unmount();
      renderWithAuth();

      await act(async () => {
        clientDeferred.resolve(mockClient as never);
        await flushPromises();
      });

      // 最初の mount は cleanup 時点で cancelled=true になっているため、
      // resolve 後も onAuthStateChange を呼ばない。生き残った(2回目の)
      // mount だけが購読する = 重複購読なし。
      expect(mockOnAuthStateChange).toHaveBeenCalledTimes(1);
    });
  });
});

// Issue #360: Service Worker が保存した /stock-items の HTML を、前のユーザー・
// 前のグループの在庫が出ないよう、サインアウト・グループ切り替え・ログイン開始で
// 消す。ログインは /auth/callback（サーバー）から /stock-items へ直接移り、その
// ナビゲーションを SW が保存済み HTML で即答するため、消すのは OAuth へ出る前
// でなければ間に合わない。
function UnconfirmedConsumer() {
  const { group, initialGroupId, groupsUnconfirmed, loading } = useAuth();
  if (loading) return <span>loading</span>;
  return (
    <span>
      {`group=${group?.name ?? "null"};initial=${initialGroupId ?? "none"};unconfirmed=${groupsUnconfirmed}`}
    </span>
  );
}
function UnconfirmedConsumerWithAuth({
  onReady,
}: {
  onReady: (auth: ReturnType<typeof useAuth>) => void;
}) {
  onReady(useAuth());
  return <UnconfirmedConsumer />;
}

describe("所属グループの取得が通信エラーで失敗したとき", () => {
  const session = { access_token: "tok", user: { id: "u1" } };

  it("推測グループ（initialGroupId）を保ったまま未確定として扱う", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=g1;unconfirmed=true"),
      ).toBeInTheDocument(),
    );
  });

  it("推測グループが無いときは従来どおり所属なし（未確定にしない）", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    render(
      <AuthProvider>
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=none;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
  });

  it("所属なし（403/404 の空配列）の取得結果は未確定ではなく所属なしとして確定する", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([]);
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=none;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
  });

  it("online イベントで所属を取り直して確定する", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([
        { groupId: "g1", name: "我が家", role: "owner" },
      ]);
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=g1;unconfirmed=true"),
      ).toBeInTheDocument(),
    );
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(
        screen.getByText("group=我が家;initial=g1;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
    expect(fetchMyGroups).toHaveBeenCalledTimes(2);
  });

  it("取り直しが所属なしを返したら、未確定を解いて所属なしにする", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([]);
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=true/)).toBeInTheDocument(),
    );
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=none;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
  });

  it("確定済みなら online イベントで取り直さない", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/group=我が家/)).toBeInTheDocument(),
    );
    act(() => {
      window.dispatchEvent(new Event("online"));
    });
    await flushPromises();
    expect(fetchMyGroups).toHaveBeenCalledTimes(1);
  });
});

describe("所属の未確定: 取り直しと後始末", () => {
  const session = { access_token: "tok", user: { id: "u1" } };
  const g1 = { groupId: "g1", name: "我が家", role: "owner" as const };

  it("5xx（Error HTTP 500）でも推測グループを保って未確定になる", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockRejectedValue(new Error("HTTP 500"));
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        screen.getByText("group=null;initial=g1;unconfirmed=true"),
      ).toBeInTheDocument(),
    );
  });

  it("推測グループが空文字のときは未確定にせず所属なしとして確定する", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    render(
      <AuthProvider initialGroupId="">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=false/)).toBeInTheDocument(),
    );
  });

  it("画面が表示に戻ったとき、未確定の間だけ所属を取り直す", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups)
      .mockRejectedValueOnce(new TypeError("Failed to fetch"))
      .mockResolvedValueOnce([g1]);
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=true/)).toBeInTheDocument(),
    );
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await waitFor(() =>
      expect(
        screen.getByText("group=我が家;initial=g1;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
    expect(fetchMyGroups).toHaveBeenCalledTimes(2);
    act(() => {
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await flushPromises();
    expect(fetchMyGroups).toHaveBeenCalledTimes(2);
  });

  it("セッションが無くなったら未確定を解く", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    let stateCallback: (event: string, session: unknown) => void = () => {};
    mockOnAuthStateChange.mockImplementation((cb) => {
      stateCallback = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumer />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=true/)).toBeInTheDocument(),
    );
    act(() => {
      stateCallback("SIGNED_OUT", null);
    });
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=false/)).toBeInTheDocument(),
    );
  });

  it("サインアウトすると未確定を解く", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    mockSignOut.mockResolvedValue({ error: null });
    vi.mocked(fetchMyGroups).mockRejectedValue(
      new TypeError("Failed to fetch"),
    );
    let signOutFn: () => Promise<void> = async () => {};
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumerWithAuth onReady={(a) => (signOutFn = a.signOut)} />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(screen.getByText(/unconfirmed=true/)).toBeInTheDocument(),
    );
    await act(async () => {
      await signOutFn();
    });
    expect(screen.getByText(/unconfirmed=false/)).toBeInTheDocument();
  });

  it("古い応答は捨てる: 確定したあとに、遅れて届いた失敗で未確定へ戻らない", async () => {
    mockGetSession.mockResolvedValue({ data: { session } });
    let rejectFirst: (e: unknown) => void = () => {};
    vi.mocked(fetchMyGroups)
      .mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectFirst = reject;
        }),
      )
      .mockResolvedValueOnce([g1]);
    let refresh: () => Promise<void> = async () => {};
    render(
      <AuthProvider initialGroupId="g1">
        <UnconfirmedConsumerWithAuth
          onReady={(a) => (refresh = a.refreshGroup)}
        />
      </AuthProvider>,
    );
    await waitFor(() => expect(fetchMyGroups).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(typeof refresh).toBe("function"));
    // 1 本目が未着のうちに、強制再取得（2 本目）が成功する
    await act(async () => {
      await refresh();
    });
    await waitFor(() =>
      expect(
        screen.getByText("group=我が家;initial=g1;unconfirmed=false"),
      ).toBeInTheDocument(),
    );
    await act(async () => {
      rejectFirst(new TypeError("Failed to fetch"));
      await flushPromises();
    });
    expect(
      screen.getByText("group=我が家;initial=g1;unconfirmed=false"),
    ).toBeInTheDocument();
  });

  describe("推測グループが所属に含まれないとき", () => {
    let storage: FakeCacheStorage;
    beforeEach(async () => {
      storage = await createFakeCacheStorageWithSavedStockItems();
      vi.stubGlobal("caches", storage);
    });
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("保存済みの在庫一覧を消す", async () => {
      mockGetSession.mockResolvedValue({ data: { session } });
      vi.mocked(fetchMyGroups).mockResolvedValue([
        { groupId: "g2", name: "実家", role: "member" },
      ]);
      render(
        <AuthProvider initialGroupId="g1">
          <UnconfirmedConsumer />
        </AuthProvider>,
      );
      await waitFor(() =>
        expect(screen.getByText(/group=実家/)).toBeInTheDocument(),
      );
      await waitFor(() =>
        expect(
          storage.hasEntry("pantry-stock-items-page", "/stock-items"),
        ).toBe(false),
      );
    });

    it("推測グループが所属に含まれるなら消さない", async () => {
      mockGetSession.mockResolvedValue({ data: { session } });
      vi.mocked(fetchMyGroups).mockResolvedValue([g1]);
      render(
        <AuthProvider initialGroupId="g1">
          <UnconfirmedConsumer />
        </AuthProvider>,
      );
      await waitFor(() =>
        expect(screen.getByText(/group=我が家/)).toBeInTheDocument(),
      );
      await flushPromises();
      expect(storage.hasEntry("pantry-stock-items-page", "/stock-items")).toBe(
        true,
      );
    });
  });
});

describe("保存済みの在庫一覧の破棄", () => {
  const PAGE_CACHE = "pantry-stock-items-page";
  let storage: FakeCacheStorage;
  let deletedAt: number | undefined;

  beforeEach(async () => {
    storage = await createFakeCacheStorageWithSavedStockItems();
    deletedAt = undefined;
    // 消えた瞬間を記録し、Supabase 呼び出しとの前後を比べる
    const originalDelete = storage.delete.bind(storage);
    storage.delete = async (name: string) => {
      if (name === PAGE_CACHE) deletedAt ??= performance.now();
      return originalDelete(name);
    };
    const page = await storage.open(PAGE_CACHE);
    const originalEntryDelete = page.delete.bind(page);
    page.delete = async (request) => {
      deletedAt ??= performance.now();
      return originalEntryDelete(request);
    };
    vi.stubGlobal("caches", storage);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function renderSignedIn(groups: GroupInfo[]) {
    const session = { access_token: "tok", user: { id: "u1" } };
    mockGetSession.mockResolvedValue({ data: { session } });
    vi.mocked(fetchMyGroups).mockResolvedValue(groups);
    let captured: InitialGroupCaptureHandle | null = null;
    render(
      <AuthProvider>
        <InitialGroupCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );
    await waitFor(() =>
      expect(
        (captured as InitialGroupCaptureHandle | null)?.groups.length,
      ).toBe(groups.length),
    );
    return () => captured as InitialGroupCaptureHandle | null;
  }

  it("サインアウトすると、Supabase のサインアウトより前に保存済みの一覧が消える", async () => {
    let supabaseSignOutAt: number | undefined;
    mockSignOut.mockImplementation(async () => {
      supabaseSignOutAt = performance.now();
      return { error: null };
    });
    const handle = await renderSignedIn([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);

    await act(async () => {
      await handle()?.signOut();
    });

    expect(storage.hasEntry(PAGE_CACHE, "/stock-items")).toBe(false);
    expect(storage.hasEntry("pantry-static-assets", "/icon-192.png")).toBe(
      true,
    );
    expect(deletedAt).toBeDefined();
    expect(supabaseSignOutAt).toBeDefined();
    expect(deletedAt as number).toBeLessThanOrEqual(
      supabaseSignOutAt as number,
    );
  });

  it("グループを切り替えると、保存済みの一覧が消える", async () => {
    const handle = await renderSignedIn([
      { groupId: "g1", name: "我が家", role: "owner" },
      { groupId: "g2", name: "実家", role: "member" },
    ]);

    act(() => {
      handle()?.switchGroup("g2");
    });

    await waitFor(() => {
      expect(storage.hasEntry(PAGE_CACHE, "/stock-items")).toBe(false);
    });
  });

  it("Google ログインを始めると、OAuth へ移る前に保存済みの一覧が消える", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    let oauthStartedAt: number | undefined;
    mockSignInWithOAuth.mockImplementation(async () => {
      oauthStartedAt = performance.now();
      return { data: {}, error: null };
    });
    let captured: SignInCaptureHandle | null = null;
    render(
      <AuthProvider>
        <SignInCapture onReady={(h) => (captured = h)} />
      </AuthProvider>,
    );

    await act(async () => {
      await (captured as SignInCaptureHandle | null)?.signInWithGoogle();
    });

    expect(storage.hasEntry(PAGE_CACHE, "/stock-items")).toBe(false);
    expect(deletedAt).toBeDefined();
    expect(oauthStartedAt).toBeDefined();
    expect(deletedAt as number).toBeLessThanOrEqual(oauthStartedAt as number);
  });
});

// sliding-refresh-skip-middleware design.md D5: 起動時と画面に戻ったときに、
// 発行から有効期限の半分以上たっていれば、描画を妨げずに裏で更新する。
describe("AuthContext: スライディング更新", () => {
  const TTL = 172_800;
  const START = new Date("2026-12-21T00:00:00Z");
  const iatOf = (offsetSeconds: number) =>
    Math.floor(START.getTime() / 1000) + offsetSeconds;

  function tokenIssuedAt(offsetSeconds: number): string {
    const iat = iatOf(offsetSeconds);
    const payload = stringToBase64URL(JSON.stringify({ iat, exp: iat + TTL }));
    return `h.${payload}.s`;
  }

  function sessionWith(accessToken: string) {
    return { access_token: accessToken, user: { id: "u1" } };
  }

  const settle = () =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  const advance = (ms: number) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });

  function setVisibility(state: "visible" | "hidden") {
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => state,
    });
    document.dispatchEvent(new Event("visibilitychange"));
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(START);
    vi.mocked(fetchMyGroups).mockResolvedValue([
      { groupId: "g1", name: "我が家", role: "owner" },
    ]);
    mockRefreshSession.mockResolvedValue({ data: {}, error: null });
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => "visible",
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    // biome-ignore lint/suspicious/noExplicitAny: テスト用のスタブを外す
    delete (window as any).requestIdleCallback;
    // biome-ignore lint/suspicious/noExplicitAny: テスト用のスタブを外す
    delete (window as any).cancelIdleCallback;
  });

  it("(a) 半分を過ぎたトークンで起動すると、idle のあとに refreshSession が 1 回だけ呼ばれる", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();

    expect(screen.getByText("authenticated:我が家")).toBeInTheDocument();
    expect(mockRefreshSession).not.toHaveBeenCalled();

    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });

  it("(a) requestIdleCallback があれば、それが発火するまで呼ばれない", async () => {
    let idleCb: (() => void) | undefined;
    // biome-ignore lint/suspicious/noExplicitAny: jsdom に無い API のスタブ
    (window as any).requestIdleCallback = (cb: () => void) => {
      idleCb = cb;
      return 1;
    };
    // biome-ignore lint/suspicious/noExplicitAny: jsdom に無い API のスタブ
    (window as any).cancelIdleCallback = vi.fn();
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
    expect(idleCb).toBeDefined();

    await act(async () => {
      idleCb?.();
    });

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });

  it("(b) 発行直後のトークンでは呼ばれない", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(0)) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it("(b') iat / exp の無いトークン（exp の読めないトークン）では呼ばれない", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith("tok") },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it("(c) 表示に戻ったとき、その時点で半分を過ぎていれば呼ばれる。hidden になっただけでは呼ばれない", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(0)) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).not.toHaveBeenCalled();

    // 時間が半分を過ぎるまで経過。hidden になっただけでは呼ばれない。
    vi.setSystemTime(new Date(START.getTime() + (TTL / 2 + 1) * 1000));
    act(() => setVisibility("hidden"));
    await advance(10_000);
    expect(mockRefreshSession).not.toHaveBeenCalled();

    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });

  it("(c') 表示に戻ってもセッションが無ければ呼ばれない", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    renderWithAuth();
    await settle();

    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it("(d) 実行中に visibilitychange が重なっても、2 回目は呼ばれない", async () => {
    const pending = deferred<{ data: unknown; error: Error | null }>();
    mockRefreshSession.mockReturnValue(pending.promise);
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    // 失敗で完了した後は、次の契機で再試行できる（成功後は最低間隔が空く）。
    await act(async () => {
      pending.resolve({ data: {}, error: new Error("x") });
    });
    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(2);
  });

  it("(e) refreshSession が解決しなくても、認証済みの子要素が描画される", async () => {
    mockRefreshSession.mockReturnValue(new Promise(() => {}));
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
    expect(screen.getByText("authenticated:我が家")).toBeInTheDocument();
  });

  it.each([
    [
      "エラーで解決",
      () => Promise.resolve({ data: {}, error: new Error("x") }),
    ],
    ["reject", () => Promise.reject(new Error("network"))],
  ])(
    "(f) refreshSession が%sしても、session は残り、未処理の rejection も出ない",
    async (_l, impl) => {
      const unhandled = vi.fn();
      process.on("unhandledRejection", unhandled);
      try {
        mockRefreshSession.mockImplementation(impl);
        mockGetSession.mockResolvedValue({
          data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
        });
        renderWithAuth();
        await settle();
        await advance(10_000);
        // 未処理の rejection は次のタスクで通知される。
        await act(async () => {
          vi.useRealTimers();
          await new Promise((r) => setTimeout(r, 10));
        });

        expect(mockRefreshSession).toHaveBeenCalledTimes(1);
        expect(screen.getByText("authenticated:我が家")).toBeInTheDocument();
        expect(unhandled).not.toHaveBeenCalled();
        expect(mockPush).not.toHaveBeenCalled();
        expect(mockReplace).not.toHaveBeenCalled();
      } finally {
        process.off("unhandledRejection", unhandled);
      }
    },
  );

  it("(g) getSession が期限切れを内部で更新して発行直後のトークンを返した場合、呼ばれない", async () => {
    // supabase-js の getSession() は期限切れなら更新してから解決する。
    // AuthContext が見るのは更新後（発行直後）のトークンだけ。
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-5)) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it("(h) StrictMode の二重マウントでも、起動時の呼び出しは 1 回", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    render(
      <StrictMode>
        <AuthProvider>
          <TestConsumer />
        </AuthProvider>
      </StrictMode>,
    );
    await settle();
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });

  it("(i) unmount 後は visibilitychange で呼ばれず、予約済みの更新も取り消される", async () => {
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    const view = renderWithAuth();
    await settle();
    // idle の前に unmount
    view.unmount();
    await advance(10_000);
    expect(mockRefreshSession).not.toHaveBeenCalled();

    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).not.toHaveBeenCalled();
  });

  it("端末の時計が寿命の半分以上進んでいても、成功後は最低間隔（寿命の半分）が経つまで再実行せず、ループしない", async () => {
    let listener: ((event: string, s: unknown) => void) | undefined;
    mockOnAuthStateChange.mockImplementation((cb) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    // 端末の時計が 25 時間進んでいる: サーバーが発行した直後のトークン（iat は
    // サーバーの時計）でも、端末の時計では常に半分過ぎと判定される。
    vi.setSystemTime(new Date(START.getTime() + 25 * 3600 * 1000));
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(0)) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    // 更新後の新しいトークンも端末の時計では半分過ぎ。TOKEN_REFRESHED が来ても、
    // 表示に戻っても、再び呼ばれない。
    await act(async () => {
      listener?.("TOKEN_REFRESHED", sessionWith(tokenIssuedAt(1)));
    });
    await advance(10_000);
    act(() => setVisibility("visible"));
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    // 最低間隔（寿命の半分 = 24h）が経てば、次の契機で再び呼ばれる。
    await advance((TTL / 2) * 1000);
    act(() => setVisibility("visible"));
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(2);
  });

  it("更新が失敗したときは最低間隔の対象にならず、次の契機で再試行される", async () => {
    mockRefreshSession.mockResolvedValue({ data: {}, error: new Error("x") });
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(2);
  });

  it("refreshSession が解決しなくても、30 秒経てば実行中の扱いを解除し、次の契機で再試行できる", async () => {
    mockRefreshSession.mockReturnValue(new Promise(() => {}));
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    // 30 秒以内は重ねて呼ばない
    act(() => setVisibility("visible"));
    await advance(5_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    await advance(30_000);
    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(2);
  });

  it("更新が成功して TOKEN_REFRESHED が届き新しいトークンに差し替わると、それ以上は更新しない", async () => {
    let listener: ((event: string, s: unknown) => void) | undefined;
    mockOnAuthStateChange.mockImplementation((cb) => {
      listener = cb;
      return { data: { subscription: { unsubscribe: vi.fn() } } };
    });
    mockGetSession.mockResolvedValue({
      data: { session: sessionWith(tokenIssuedAt(-(TTL / 2 + 1))) },
    });
    renderWithAuth();
    await settle();
    await advance(10_000);
    expect(mockRefreshSession).toHaveBeenCalledTimes(1);

    await act(async () => {
      listener?.("TOKEN_REFRESHED", sessionWith(tokenIssuedAt(0)));
    });
    act(() => setVisibility("visible"));
    await advance(10_000);

    expect(mockRefreshSession).toHaveBeenCalledTimes(1);
  });
});
