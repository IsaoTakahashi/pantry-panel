import fs from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import { createClient } from "@supabase/supabase-js";
import {
  AUTH_TOKEN_COOKIE,
  buildStorageState,
  expireAccessToken,
  forgeSignature,
  readAccessTokenExpFromCookies,
  signInFreshSession,
  withInvalidRefreshToken,
} from "./fixtures/sessionStorageState";

// Issue #182: layout→AuthContext→AuthGuard→useStockItems→page.tsx
// の SSR 連鎖全体が正しく繋がっているかを検証する唯一のテスト。ここが無いと、
// 実装がクライアントフェッチに静かにフォールバックし続けていても、既存の
// E2E は最終描画状態への自動待機（toBeVisible 等）で書かれているため誰も
// 気づけない（testing.md 2026-09-04 の networkidle proxy の教訓と同種の穴）。

async function seedItem(
  itemName: string,
): Promise<{ cleanup: () => Promise<void> }> {
  const supabaseUrl = process.env.E2E_SUPABASE_URL;
  const supabaseAnonKey = process.env.E2E_SUPABASE_ANON_KEY;
  const testEmail = process.env.E2E_TEST_EMAIL;
  const testPassword = process.env.E2E_TEST_PASSWORD;
  const backendUrl = process.env.PREVIEW_BACKEND_URL || "http://localhost:8080";

  const groupFile = path.join(process.cwd(), ".auth", "group.json");
  const { id: groupId } = JSON.parse(fs.readFileSync(groupFile, "utf8")) as {
    id: string;
  };

  if (!supabaseUrl || !supabaseAnonKey || !testEmail || !testPassword) {
    throw new Error("E2E env vars not set");
  }

  const supabase = createClient(supabaseUrl, supabaseAnonKey);
  const { data, error } = await supabase.auth.signInWithPassword({
    email: testEmail,
    password: testPassword,
  });
  if (error || !data.session) {
    throw new Error(`sign-in failed: ${error?.message}`);
  }

  const headers = {
    Authorization: `Bearer ${data.session.access_token}`,
    "X-Active-Group-ID": groupId,
    "Content-Type": "application/json",
  };

  const createResp = await fetch(`${backendUrl}/api/stock-items`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      name: itemName,
      category: "調味料",
      wantToBuy: false,
    }),
  });
  if (!createResp.ok) {
    throw new Error(`seed item failed: ${createResp.status}`);
  }
  const created = (await createResp.json()) as { id: string };

  return {
    cleanup: async () => {
      await fetch(`${backendUrl}/api/stock-items/${created.id}`, {
        method: "DELETE",
        headers,
      });
    },
  };
}

test.describe("SSR stock-items (Issue #182)", () => {
  test("cookie設定済み・有効なgroupIdのとき、JS実行前の初期HTMLに商品名が含まれる", async ({
    browser,
  }) => {
    // "確認"/"キャンセル" 等、UI のボタンラベルと部分一致しうる文字列は避ける
    // （getByRole の name は既定で部分一致するため、並行実行中の他 spec の
    // ロケータと衝突しうる。実際に "SSR確認用商品-" 名で他 spec の
    // getByRole('button', { name: '確認' }) が誤ヒットする事故が発生した）。
    const itemName = `ssr-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      // storageState はデフォルトプロジェクトの認証済み状態
      // (.auth/user.json、global-setup.ts で cookie/localStorage 両方に
      // active group が書き込み済み) をそのまま引き継ぐ。JS を無効化して
      // hydration前のSSR HTMLだけを見る。
      const context = await browser.newContext({ javaScriptEnabled: false });
      const page = await context.newPage();

      // レスポンス本文 (`response.text()`) に対する toContain ではなく、
      // 描画された DOM を locator で検証する。
      // 理由: レスポンス本文には RSC の flight ペイロード
      // (`self.__next_f.push(...)`、hydration 用にNext.jsが埋め込む
      // シリアライズ済みデータ) が含まれるため、AuthGuard (Client Component) が
      // ゲートを開かず何も描画していなくても商品名は本文に現れる。つまり
      // 認証ブートストラップ連鎖が下流で壊れていても素通りしてしまい、
      // このテストが唯一検証すべき対象を何も検証できていなかった。
      // `article[aria-label=商品名]` は `ItemCard` が描画する要素そのもの
      // (src/components/ItemCard.tsx) であり、これが初期HTMLに存在することは
      // layout（cookie から初期の認証状態を決める）→AuthContext→AuthGuard→
      // useStockItems→page.tsx の連鎖が全て繋がったことを意味する。
      // /stock-items は middleware を通らない（sliding-refresh-skip-middleware）。
      // 以前あった「streaming SSR の hidden template により toBeVisible が
      // 失敗しうる」という懸念は、`stock-items/page.tsx` から `<Suspense>` 境界
      // 自体を削除したことで解消済み（`layout.tsx` の `export const instant =
      // false` は Cache Components のビルド時検証を無効化するだけで、この
      // streaming 挙動までは抑止しない。詳細は page.tsx のコメント参照）。
      // 初期HTMLは Suspense の fallback ではなく実データで返る。
      const response = await page.goto("/stock-items");
      if (!response) throw new Error("no response from /stock-items");
      await expect(page.getByRole("article", { name: itemName })).toBeVisible();

      await context.close();
    } finally {
      await cleanup();
    }
  });
});

// 実際にログインして得たセッションのうち、アクセストークンの署名部だけを
// 同じ長さの乱数に置き換えた storageState を組み立てる。header / payload
// （`exp`）と `expires_at` は期限内のまま残すため、SSR は期限内として Go API
// を呼び、署名を検証するのは Go API だけになる。
// activeGroupId cookie が無いと page は Go API を呼ばずに null を返し、
// 検証が空振りするため必ずセットする（buildStorageState が入れる）。
async function buildForgedStorageState(origin: string) {
  const { session, groupId } = await signInFreshSession();
  return {
    groupId,
    storageState: buildStorageState({
      session: forgeSignature(session),
      groupId,
      origin,
    }),
  };
}

test.describe("SSR stock-items: 署名が不正なトークン (Issue #306)", () => {
  // Scenario: S-5
  test("S-5: 期限内だが署名が不正なトークンでは在庫が HTML に載らず、cookie が消されて /login に着地する", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    const itemName = `forged-sig-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      const { storageState } = await buildForgedStorageState(baseURL);
      // storageState はプロジェクト既定（.auth/user.json）を継承させず、
      // 明示的に渡す（decision-log 2026-09-10）
      const context = await browser.newContext({ storageState });

      // (1) リダイレクトを追わずに /stock-items の応答そのものを見る。
      // dev では redirect() が 307 になるが、本番ビルド（PPR の静的シェルを
      // 先に流すストリーミング応答）ではステータスが 200 で確定済みのため、
      // Next.js は RSC ペイロード内に redirect の digest
      // （`NEXT_REDIRECT;replace;/auth/clear-session;307;`）を埋め込み、
      // クライアントのルーターが遷移する。どちらの形でも行き先が
      // /auth/clear-session であることと、在庫が載らないことを確認する
      const direct = await context.request.get("/stock-items", {
        maxRedirects: 0,
      });
      const directBody = await direct.text();
      if (direct.status() >= 300 && direct.status() < 400) {
        expect(new URL(direct.headers().location ?? "", baseURL).pathname).toBe(
          "/auth/clear-session",
        );
      } else {
        expect(direct.status()).toBe(200);
        expect(directBody).toMatch(
          /NEXT_REDIRECT;(?:replace|push);\/auth\/clear-session;30[78];|http-equiv="refresh"[^>]*url=\/auth\/clear-session/,
        );
      }
      expect(directBody).not.toContain(itemName);

      // (2) JS 有効のブラウザで開き、/login に着地して留まることを確認する
      const page = await context.newPage();
      const documentBodies: string[] = [];
      page.on("response", async (response) => {
        if (response.request().resourceType() !== "document") return;
        if (response.status() >= 300 && response.status() < 400) return;
        documentBodies.push(await response.text().catch(() => ""));
      });

      await page.goto("/stock-items");
      await expect(page).toHaveURL(/\/login$/);
      // /login から /stock-items へ押し戻されるループが起きないこと
      await page.waitForTimeout(2_000);
      await expect(page).toHaveURL(/\/login$/);

      const remaining = (await context.cookies()).filter((cookie) =>
        AUTH_TOKEN_COOKIE.test(cookie.name),
      );
      expect(remaining).toEqual([]);
      for (const body of documentBodies) {
        expect(body).not.toContain(itemName);
      }
      await expect(page.getByText(itemName)).toHaveCount(0);

      await context.close();
    } finally {
      await cleanup();
    }
  });
});

// sliding-refresh-skip-middleware（Issue #362）。/stock-items は middleware を
// 通らず、トークンの更新はクライアントが行う。e2e-design.md の S-1・S-3・S-6〜S-8。
test.describe("SSR stock-items: middleware を通らない (Issue #362)", () => {
  // S-1: matcher から外れていること。Server-Timing の `claims` 区間は
  // middleware だけが付ける。
  test("S-1: /stock-items の応答には middleware の Server-Timing(claims) が付かず、/invite には付く", async ({
    request,
  }) => {
    const stockItems = await request.get("/stock-items", { maxRedirects: 0 });
    expect(stockItems.status()).toBe(200);
    expect(stockItems.headers()["server-timing"] ?? "").not.toContain("claims");

    // 対照。これが無いと、dev server が Server-Timing を返さない場合にも通る。
    // 万一コンテキストが未認証でも、/login へのリダイレクト先（middleware が
    // 早く return して Server-Timing を付けない）を追わないよう maxRedirects: 0。
    const invite = await request.get("/invite", { maxRedirects: 0 });
    expect(invite.headers()["server-timing"] ?? "").toContain("claims");
  });

  // S-3: cookie 名の組み立て（リダイレクト規則の `missing`）と、
  // getServerAuthBootstrap() のチャンク結合を通しで見る。
  test("S-3: チャンク分割された cookie だけでも /login へ送られず、JS 無効で在庫が初期 HTML に入る", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    const itemName = `chunked-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      const { session, groupId } = await signInFreshSession();
      const storageState = buildStorageState({
        session,
        groupId,
        origin: baseURL,
        chunkSize: 1000,
      });
      const authCookieNames = storageState.cookies
        .map((c) => c.name)
        .filter((name) => AUTH_TOKEN_COOKIE.test(name));
      // 前提の確認: 分割された cookie だけで、分割しない名前は持たない
      expect(authCookieNames.length).toBeGreaterThan(1);
      expect(authCookieNames.every((name) => /\.\d+$/.test(name))).toBe(true);

      const context = await browser.newContext({
        storageState,
        javaScriptEnabled: false,
      });
      const page = await context.newPage();
      await page.goto("/stock-items");

      await expect(page).toHaveURL(/\/stock-items$/);
      await expect(page.getByRole("article", { name: itemName })).toBeVisible();
      await context.close();
    } finally {
      await cleanup();
    }
  });

  // S-6: 期限切れの回。SSR は Go API を呼ばず、ブラウザの supabase-js が
  // 更新して在庫を取得する。
  test("S-6: 期限切れのトークンでは SSR が在庫を載せず、ブラウザが更新して在庫を表示する", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    const itemName = `expired-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      const { session, groupId } = await signInFreshSession();
      const storageState = buildStorageState({
        session: expireAccessToken(session),
        groupId,
        origin: baseURL,
      });
      const context = await browser.newContext({ storageState });

      // (1) SSR の応答: 200 で、在庫は載らない。(4) 更新後の cookie を
      // 返さない（サーバーは更新しない）。
      const direct = await context.request.get("/stock-items", {
        maxRedirects: 0,
      });
      expect(direct.status()).toBe(200);
      expect(await direct.text()).not.toContain(itemName);
      const setCookies = direct
        .headersArray()
        .filter((h) => h.name.toLowerCase() === "set-cookie");
      expect(
        setCookies.filter((h) => /^sb-.+-auth-token/.test(h.value)),
      ).toEqual([]);

      // (2) ブラウザからの更新の通信
      const page = await context.newPage();
      const refreshRequests: string[] = [];
      page.on("request", (request) => {
        if (
          request.method() === "POST" &&
          request.url().includes("/auth/v1/token") &&
          request.url().includes("grant_type=refresh_token")
        ) {
          refreshRequests.push(request.url());
        }
      });
      // 最初の document 応答にも在庫は載らない
      const documentBodies: string[] = [];
      page.on("response", async (response) => {
        if (response.request().resourceType() !== "document") return;
        if (response.status() >= 300 && response.status() < 400) return;
        documentBodies.push(await response.text().catch(() => ""));
      });

      // (3) 更新後に在庫が表示され、/login へは送られない
      await page.goto("/stock-items");
      await expect(page.getByRole("article", { name: itemName })).toBeVisible();
      await expect(page).toHaveURL(/\/stock-items$/);
      expect(refreshRequests.length).toBeGreaterThan(0);
      for (const body of documentBodies) {
        expect(body).not.toContain(itemName);
      }

      // (5) 更新後の cookie のアクセストークンの exp が未来になっている
      const exp = readAccessTokenExpFromCookies(await context.cookies());
      expect(exp).not.toBeNull();
      expect(exp as number).toBeGreaterThan(Math.floor(Date.now() / 1000));

      await context.close();
    } finally {
      await cleanup();
    }
  });

  // S-7: refresh token も無効。ログインへの導線が出て、リダイレクトを繰り返さない。
  test("S-7: 期限切れで refresh token も無効なら、ログインへの導線が出て、リダイレクトを繰り返さない", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    const itemName = `invalid-refresh-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      const { session, groupId } = await signInFreshSession();
      const storageState = buildStorageState({
        session: withInvalidRefreshToken(expireAccessToken(session)),
        groupId,
        origin: baseURL,
      });
      const context = await browser.newContext({ storageState });
      const page = await context.newPage();
      const documentBodies: string[] = [];
      page.on("response", async (response) => {
        if (response.request().resourceType() !== "document") return;
        if (response.status() >= 300 && response.status() < 400) return;
        documentBodies.push(await response.text().catch(() => ""));
      });

      // (1)(2) 導線が出て、URL は変わらない
      await page.goto("/stock-items");
      await expect(page.getByText("ログインが必要です")).toBeVisible();
      await page.waitForTimeout(2_000);
      await expect(page).toHaveURL(/\/stock-items$/);

      // (3) supabase-js が cookie を消している
      expect(
        (await context.cookies()).filter((c) => AUTH_TOKEN_COOKIE.test(c.name)),
      ).toEqual([]);

      // (4) 再読み込みすると、cookie が無いのでリダイレクト規則で /login へ
      // 送られ、そこに留まる
      await page.reload();
      await expect(page).toHaveURL(/\/login$/);
      await page.waitForTimeout(2_000);
      await expect(page).toHaveURL(/\/login$/);

      // (5) どの document 応答にも在庫は載らない
      for (const body of documentBodies) {
        expect(body).not.toContain(itemName);
      }

      await context.close();
    } finally {
      await cleanup();
    }
  });

  // S-8: 更新が一時障害で失敗しても、/login へ送られず cookie も消えない。
  test("S-8: 期限切れで更新が一時障害で失敗しても、/login へ送られず cookie は消えない。再読み込みで回復する", async ({
    browser,
    baseURL,
  }) => {
    if (!baseURL) throw new Error("baseURL is not configured");
    const itemName = `transient-seed-${Date.now()}`;
    const { cleanup } = await seedItem(itemName);

    try {
      const { session, groupId } = await signInFreshSession();
      const storageState = buildStorageState({
        session: expireAccessToken(session),
        groupId,
        origin: baseURL,
      });
      const context = await browser.newContext({ storageState });
      const page = await context.newPage();

      // supabase-js は retryable なエラーを最大約 25 秒再試行し、その間
      // getSession() は解決しない。再試行の完了は待たず、3 秒時点で見る。
      await page.route("**/auth/v1/token**", (route) => route.abort());
      await page.goto("/stock-items");
      await page.waitForTimeout(3_000);
      await expect(page).toHaveURL(/\/stock-items$/);
      expect(
        (await context.cookies()).filter((c) => AUTH_TOKEN_COOKIE.test(c.name))
          .length,
      ).toBeGreaterThan(0);

      // 通信が戻ったら、再読み込みで更新が成功して在庫が表示される
      // （同じ refresh token の失敗は supabase-js のクライアント単位で
      // キャッシュされるので、回復はページ内ではなく再読み込みで確かめる）
      await page.unroute("**/auth/v1/token**");
      await page.reload();
      await expect(page.getByRole("article", { name: itemName })).toBeVisible();
      await expect(page).toHaveURL(/\/stock-items$/);

      await context.close();
    } finally {
      await cleanup();
    }
  });
});
