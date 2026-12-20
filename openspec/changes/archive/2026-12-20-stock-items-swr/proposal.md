## Why

ログイン済みで在庫一覧を開いてから最初の在庫が出るまで、本番（デスクトップ、Service Worker あり）で中央値 221ms かかる（2026-12-19 計測、7 回）。目標はその 10 分の 1 の約 22ms で、Go API が warm でも 25〜50ms かかるため、ネットワークを待つ限り届かない。2 回目以降の表示は端末内に残した前回の HTML で先に描き、最新の在庫は裏で取り直す（Issue #360）。

## What Changes

- Service Worker は `/stock-items` の HTML を、キャッシュがあればそれを即座に返し、裏でネットワークから取り直して次回用に保存する（stale-while-revalidate）。`/stock-items` 以外のページは今の NetworkFirst のまま
- キャッシュに保存するのは、在庫が入った正常な `/stock-items` の応答だけにする
- SSR は描画した時刻を HTML に埋め込む。画面はその時刻が一定以上前なら「古い在庫を表示中」と判断する
- 古い在庫を表示中は、ヘッダーの小さなバッジ（スピナーと「◯分前」）、ヘッダー直下の細い読み込みバー、一覧の減光で示す。画面側の在庫取得で最新が届いたら消す。圏外で取得できない間は出し続ける
- 古い在庫を表示したら、Realtime の接続を待たずにすぐ最新の在庫を取りに行く
- サインアウト、ユーザーの交代、グループの切り替えのときに、保存した `/stock-items` の HTML を消す
- 最新の取得が認証・所属の理由で拒否されたら（トークンを更新しても続く 401、403、または裏の HTML 取得がログイン画面・グループなし画面への転送になる）、保存した HTML を消す。401 はログイン画面へ移し、403 の移動は所属の確定結果で AuthGuard に任せる（所属が残るなら移さない）
- デプロイ時にはキャッシュを消さない（既存の precache とチャンク読み込み失敗時の自己回復に任せる）

## Capabilities

### New Capabilities
- `stock-items-cached-display`: 在庫一覧を端末に保存した前回の HTML から即表示すること、古さの判定と印、最新への差し替え、キャッシュの破棄（サインアウト・ユーザー交代・グループ切り替え・取得拒否）

### Modified Capabilities
- `frontend-pwa`: 「Service Worker のランタイムキャッシュ戦略」で、`/stock-items` の HTML を NetworkFirst から stale-while-revalidate に変え、正常な応答だけを保存する

## Impact

- `frontend/src/sw.ts`（`/stock-items` 用のランタイムキャッシュ規則と保存条件）
- `frontend/src/app/stock-items/page.tsx` ほか（描画時刻の埋め込み。Suspense 境界を置かない構造と、JS 無効でも在庫が出る要件は維持する）
- `frontend/src/app/stock-items/useStockItems.ts`・`StockItemsClient`（古い表示のときのマウント時取得、印の状態、Realtime の SUBSCRIBED 再取得との重複、Issue #338 の順不同応答を悪化させないこと）
- `frontend/src/contexts/AuthContext.tsx`、ログイン成功時と `/auth/clear-session`（キャッシュの破棄）
- E2E: 既存の `mock`/`preview` project は SW を block したまま。SW 経由の挙動は独立した spec で検証する
- 1 回の表示で Go API の在庫取得が 2 回（裏の SSR と画面側の取得）になる。家庭用の規模なので許容する
- 依存の追加なし。バックエンドの変更なし

## ユーザーシナリオとテスト設計

本変更はフロントエンド（Service Worker と在庫一覧画面、AuthContext）だけの変更で、API 契約の変更はない。

- **フロントエンドシナリオ**: specs の 22 Scenario（`stock-items-cached-display` 15 件、`frontend-pwa` 7 件）を S-1〜S-22 に対応づける。どの Scenario にも検証手段が 1 つ以上ある
- **バックエンドシナリオ**: なし（Go API は変えない。1 回の表示で在庫取得が 2 回になる点は本番計測で見る）

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest） | 保存してよい応答の判定、SW プラグイン、古さの判定と文言、画面の印・差し替え・拒否時の扱い（更新が圏外のとき、グループ切り替え時の古い一覧の破棄と遅れて届く結果の破棄を含む）、破棄の呼び出し | 走る |
| E2E `sw` project（Playwright、本番ビルド、SW 有効、認証なし） | SW が `/stock-items` を保存済み HTML で即返すこと、未ログインの取り直しで保存が消えること、オフライン時 | 走らない（`npm run test:e2e:sw` で手元実行。既存どおり） |
| 手動確認（tasks 7.2） | 認証付きで 2 回目の表示が保存済み HTML から出て、印が出て、最新取得で消えること | — |
| 本番計測（tasks 8.1） | 最初の在庫カードまでの中央値が約 22ms 以内か、最新が届くまでの時間 | — |

#### 画面の手がかり（テストと実装の約束）

- 印のバッジは `role="status"` の要素で、経過時間の文言（「たった今」「5分前」など）を含む
- 読み込みバーは `role="progressbar"`
- 一覧の減光は、在庫カードの祖先に `aria-busy="true"` を付けて表す（見た目の減光と同じ状態を支援技術にも伝える）
- 保存してよい一覧の目印は `data-stock-snapshot-at="<描画時刻 epoch ms>"`。`initialItems` が非 null のときだけ出す
- 純粋関数と SW プラグインは `src/lib/stockItemsPageCache.ts`（`STOCK_ITEMS_PAGE_CACHE`、`isCacheableStockItemsHtml`、`isAuthRedirectHtml`、`clearStockItemsPageCache`、`stockItemsPageCachePlugin`）に置く。`sw.ts` は import 時に `new Serwist` を実行するので単体テストから読めないため
- 古さの判定は `src/app/stock-items/snapshotAge.ts`（`STALE_THRESHOLD_MS`、`isSnapshotStale(renderedAt, now)`、`formatSnapshotAge(elapsedMs)`）
- `StockItemsClient` は `renderedAt: number` を prop で受ける

#### 認証付きの SW 挙動を E2E に足すか

足さない。代わりに、認証なしの `sw` project に「保存済みの一覧を CacheStorage に直接置く」E2E を足す（既存 S-8 と同じ手法）。

- 認証付きで在庫が描画された HTML を SW に保存させるには、SSR が Go API を呼ぶ必要がある。ローカルでは `go run` の backend（Supabase pooler の接続を握る）が要り、`page.route` は SSR のサーバー側の取得も SW が出す取得も横取りできない。mock API に差し替えても、検証できるのは結局「目印のある HTML が保存されるか」で、これはプラグインの単体テストで確かめられる
- `sw` project は CI で走っていない。認証付きの spec を足しても、CI の安全網にはならず、手元で backend を起動する手間だけが増える
- 認証なしでも、未ログイン（セッション cookie なし）の `/stock-items` は `next.config.ts` の redirects による 307 → `/login` になる（#362 で middleware から移った）。保存済みの一覧を置いておけば、「SW が保存済み HTML を即返す」「裏の取り直しが転送なら保存を消す（上書きしない）」「オフラインでも返る」を実ブラウザ・実 SW で確かめられる
- 認証付きの通し（保存 → 2 回目に即表示 → 印 → 最新で消える）は tasks 7.2 の手動確認と 8.1 の本番計測で確かめる
- 補足: `.auth/user.json` の cookie は `domain: localhost` で port を区別しないため、将来 `sw` project に `storageState` を与えれば認証付きにできる（localStorage は origin ごとなので active group は cookie 側に頼る）。backend が要る点は変わらない

### フロントエンドシナリオ

#### サマリ

| # | シナリオ（spec の Scenario） | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | 2 回目の表示はネットワークを待たずに在庫が出る | Prod / SW | E2E（sw）+ 本番計測 |
| S-2 | 保存済みの一覧がなければネットワークから表示する | - | Frontend Unit |
| S-3 | 在庫が入った応答は保存される | - | Frontend Unit |
| S-4 | 転送やエラーの応答は保存されない | - / SW | Frontend Unit + E2E（sw） |
| S-5 | 保存済みの古い一覧を表示すると印が出る | - | Frontend Unit |
| S-6 | 新しい一覧には印が出ない | - | Frontend Unit |
| S-7 | 古い一覧の表示中も操作できる | - | Frontend Unit |
| S-8 | 最新が届くと一覧が置き換わり印が消える | - | Frontend Unit |
| S-9 | Realtime の接続を待たずに取得する | - | Frontend Unit |
| S-10 | 圏外では古い一覧と印が残る | - | Frontend Unit |
| S-11 | 所属を外されたユーザーは保存済みの一覧を消され、所属が残れば別グループの在庫に切り替わる | - | Frontend Unit |
| S-11b | 更新すれば通る 401 ではサインアウトしない | - | Frontend Unit |
| S-12 | 認証が失効したユーザーはログイン画面へ移る | - / SW | Frontend Unit + E2E（sw） |
| S-13 | サインアウト後に別ユーザーでログインしても前の在庫は出ない | - | Frontend Unit |
| S-14 | グループを切り替えた後は前のグループの在庫は出ない | - | Frontend Unit |
| S-15 | デプロイ後の初回表示も保存済みの一覧から出て操作できる | Prod | 手動確認（7.2）+ 本番計測（8.1） |
| S-16 | API レスポンスはキャッシュされない | SW | E2E（既存 S-6）+ Unit（既存ソース検査） |
| S-17 | 静的アセットはキャッシュ優先で返る | SW | E2E（既存 S-7）+ Unit（既存ソース検査） |
| S-18 | /stock-items の HTML はキャッシュから即座に返り、裏で更新される | SW | E2E（sw）+ Frontend Unit + 手動確認（7.2） |
| S-19 | /stock-items の異常な応答でキャッシュは更新されない | SW | Frontend Unit + E2E（sw） |
| S-20 | /stock-items はオフライン時もキャッシュから返る | SW | E2E（sw） |
| S-21 | shell HTML はオンライン時に最新を取得する | SW | E2E（既存 S-8）+ E2E（sw）+ Unit（ソース検査） |
| S-22 | shell HTML はオフライン時にキャッシュへフォールバックする | SW | Unit（既存ソース検査: NetworkFirst + networkTimeoutSeconds） |

---

#### S-1: 2 回目の表示はネットワークを待たずに在庫が出る
**Given:** 一度 `/stock-items` を正常に表示し、SW が HTML を保存している
**When:** サーバーの応答が遅い状態で再び `/stock-items` を開く
**Then:** サーバーの応答を待たずに前回の在庫カードが出る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E sw | 保存済みの `/stock-items` を置いて開くと、その HTML が表示され URL は `/stock-items` のまま（未ログインの転送を待たない） | `service-worker.spec.ts`「保存済みの /stock-items はネットワークを待たずに保存済みの HTML で表示される」 |
| 本番計測 | 8.1 で「最初の在庫カードまで」の中央値が約 22ms 以内 | 速さそのものはここでしか見られない |

**E2E判定:** Yes
**理由:** SW が navigation に保存済み HTML で答えることは実ブラウザでしか観測できない。速さは本番の条件でしか意味がない。

---

#### S-2: 保存済みの一覧がなければネットワークから表示する
**Given:** 保存済みの `/stock-items` がない（ネットワークから届いた描画直後の HTML）
**When:** 画面がマウントされる
**Then:** その一覧が出て、古さの印は出ず、取り直しもしない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `renderedAt = Date.now()` で描画すると、`role="status"` のバッジ・`progressbar`・`aria-busy` がなく、`fetchStockItems` が呼ばれない | `StockItemsClient.stale.test.tsx`「ネットワークから届いた描画直後の一覧には…」。今の挙動の回帰防止なので現時点でも通る |

**E2E判定:** No
**理由:** SW 側は「キャッシュがなければネットワークの応答を返す」Serwist 標準の挙動。画面側の判断は jsdom で確かめられる。

---

#### S-3: 在庫が入った応答は保存される
**Given:** 有効なセッションで在庫一覧が描画された 200 の応答
**When:** SW の `cacheWillUpdate` が応答を受ける
**Then:** 応答が保存され、保存される本文は読み取れる（判定で本文を消費しない）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `isCacheableStockItemsHtml` が目印ありで true。プラグインが目印ありの 200 を返し、その本文に目印が残る。`StockItemsClient` は `initialItems` 非 null のとき `data-stock-snapshot-at="<renderedAt>"` を出す。`page.tsx` は在庫取得後の時刻を `renderedAt` に渡す | `stockItemsPageCache.test.ts`、`StockItemsClient.stale.test.tsx`、`page.test.tsx` |
| 手動確認 | 7.2 で認証付きの 1 回目の表示後に `pantry-stock-items-page` にエントリができる | 認証付き E2E は足さない（上記） |

**E2E判定:** No
**理由:** 保存の可否はプラグインの戻り値で決まり、単体で確かめられる。認証付きの通しは 7.2 で見る。

---

#### S-4: 転送やエラーの応答は保存されない
**Given:** 裏の取り直しの応答が、転送（SSR の `redirect("/auth/clear-session")` は 200 + 本文 `NEXT_REDIRECT`、セッション cookie が無いときの `next.config.ts` の redirects による `/login` 行きは 307 で SW には opaqueredirect / status 0）、5xx、初期在庫なしの描画（アクセストークンが期限切れで SSR が Go API を呼ばなかった場合を含む）のいずれか
**When:** SW の `cacheWillUpdate` が応答を受ける
**Then:** 保存しない。初期在庫なし・5xx では既存の保存を残し、転送では既存の保存を消す（D3）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 目印なし・5xx（目印があっても）→ null で既存エントリが残る。`NEXT_REDIRECT;replace;/auth/clear-session` → null で既存エントリが消える。opaqueredirect → null で既存エントリが消える | `stockItemsPageCache.test.ts` |
| E2E sw | 未ログインで開くと裏の取り直しが `/login` 転送になり、置いた保存が消える | 「裏の取り直しがログイン画面への転送なら…」 |

**E2E判定:** Yes（転送のみ）
**理由:** navigation の取得が opaqueredirect になることと、Serwist のプラグインが実際にそれを受けることは実 SW でしか確かめられない。本文の判定は単体で足りる。

---

#### S-5: 保存済みの古い一覧を表示すると印が出る
**Given:** 5 分前に描画された一覧（`renderedAt = Date.now() - 5分`）
**When:** 画面がマウントされる
**Then:** 「5分前」を含むバッジ、読み込みバー、減光が出る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `role="status"` に「5分前」、`progressbar` が出る、カードの祖先が `aria-busy="true"` | `StockItemsClient.stale.test.tsx` |
| Frontend Unit | しきい値 10 秒の境界（9,999ms は古くない、10,000ms は古い）、時計のずれで未来に見える描画は古くない、文言の区切り（たった今 / N分前 / N時間前 / N日前） | `snapshotAge.test.ts` |

**E2E判定:** No
**理由:** 判定は描画時刻と現在時刻の比較だけで、jsdom で再現できる。hydration 警告が出ないことは 4.2 の確認と 7.2 で見る。

---

#### S-6: 新しい一覧には印が出ない
**Given:** 描画直後の一覧
**When:** 画面がマウントされる
**Then:** バッジ・読み込みバー・減光のどれも出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | S-2 と同じテスト。加えて、最新が届いた後に印が消えることを S-8 で見る | アンチゴール「古くないのに印が出る」の防止 |

**E2E判定:** No
**理由:** S-2 と同じ。

---

#### S-7: 古い一覧の表示中も操作できる
**Given:** 古さの印が出ていて、最新の取得が終わっていない
**When:** 在庫カードの「want to buy」を押す
**Then:** `updateStockItem` が `{ wantToBuy: true }` で呼ばれる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取得を保留にしたまま、カードの買う予定ボタンを押すと更新が呼ばれる | `StockItemsClient.stale.test.tsx` |

**E2E判定:** No
**理由:** 減光中も操作を止めないことは、ボタンが押せて更新が呼ばれることで確かめられる。

---

#### S-8: 最新が届くと一覧が置き換わり印が消える
**Given:** 古さの印が出ている
**When:** 画面側の在庫取得が成功する
**Then:** 一覧が取得結果に置き換わり、バッジ・読み込みバー・減光が消える

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 取得結果に新しい商品（砂糖）が出て、消えた商品（味噌）が消え、印が消える | `StockItemsClient.stale.test.tsx` |
| Frontend Unit | 表示直後の取得と Realtime の再取得の応答が逆順に届いても、後に始めた取得の結果が残る（D6） | `StockItemsClient.stale.test.tsx`、`useStockItems.test.ts`（Issue #338 の順不同上書き。今の実装で落ちる） |
| 本番計測 | 8.1 の「最新が届くまで」 | |

**E2E判定:** No
**理由:** 応答の順序を決定的に作れるのは単体テストだけ。

---

#### S-9: Realtime の接続を待たずに取得する
**Given:** 古い在庫を表示し、Realtime は SUBSCRIBED に達していない（`useStockItemsRealtime` はモックで一度も呼び返さない）
**When:** 画面がマウントされる
**Then:** `fetchStockItems` が呼ばれている

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `initialItems` があっても、古ければマウント直後に `fetchStockItems("test-token", "group-1")` が呼ばれる | `StockItemsClient.stale.test.tsx` |

**E2E判定:** No
**理由:** Realtime を止めた状態は単体のモックで作れる。

---

#### S-10: 圏外では古い一覧と印が残る
**Given:** 古い在庫を表示している
**When:** 取得が `TypeError("Failed to fetch")` で失敗する
**Then:** 一覧と印が残り、「商品を取得できませんでした」にならず、保存も消えず、画面も移らない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 上記をすべて確かめる | `StockItemsClient.stale.test.tsx` |

**E2E判定:** No
**理由:** 失敗の種類で分ける処理は画面側のロジックで、jsdom で再現できる。

---

#### S-11: 所属を外されたユーザーは保存済みの一覧を消され、所属が残れば別グループの在庫に切り替わる
**Given:** 古い在庫を表示し、保存済みの `/stock-items` がある
**When:** 取得が `HttpError(403)` になる
**Then:** `pantry-stock-items-page` のエントリが消える。この取得では画面を移さない。所属がゼロなら AuthGuard が `/no-group` へ移し、所属が残れば確定したグループの在庫に切り替わる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 偽の CacheStorage で保存が消え、`/no-group` への移動もサインアウトも起きない（`StockItemsClient.stale.test.tsx`）。403 の後に別グループが確定するとその在庫に切り替わり印が消える（`useStockItems.stale.test.ts`） | 所属ゼロでの `/no-group` 移動は AuthGuard の既存テスト |

**E2E判定:** No
**理由:** 403 を返す相手を E2E で用意するには backend が要る。分岐は単体で確かめられる。

---

#### S-11b: 更新すれば通る 401 ではサインアウトしない
**Given:** 古い在庫を表示し、保存済みの `/stock-items` がある
**When:** 取得が `HttpError(401)` になり、トークンの更新後の取得は成功する
**Then:** サインアウトせず、一覧が最新に置き換わり印が消える。保存は消えない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 新しいトークンで 1 回だけ取り直す、置き換わる、`signOut` が呼ばれない | `useStockItems.stale.test.ts`、`StockItemsClient.stale.test.tsx` |

**E2E判定:** No
**理由:** 401 を返す相手を E2E で用意するには backend が要る。

---

#### S-12: 認証が失効したユーザーはログイン画面へ移る
**Given:** 古い在庫を表示し、保存済みの `/stock-items` がある
**When:** 取得が `HttpError(401)` になり、トークンの更新後も 401 になる（更新できない場合を含む）。または裏の HTML の取り直しが `/login`・`/auth/clear-session` への転送になる
**Then:** 保存が消え、ログイン画面へ移る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 更新後も 401 なら保存が消え `signOut` が呼ばれる。更新できなければ取り直さず同様 | `StockItemsClient.stale.test.tsx` |
| Frontend Unit / E2E sw | 裏の取り直しが転送なら SW が保存を消す | S-4 と同じテスト |

**E2E判定:** Yes（SW 側の転送のみ）
**理由:** S-4 と同じ。

---

#### S-13: サインアウト後に別ユーザーでログインしても前の在庫は出ない
**Given:** ユーザー A が在庫一覧を表示し、保存がある
**When:** A がサインアウトする / B が Google ログインを始める
**Then:** サインアウトでは Supabase のサインアウトより前に保存が消える。ログインでは OAuth へ移る前に保存が消える

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 偽の CacheStorage で `pantry-stock-items-page` のエントリが消え、他のキャッシュは残る。消えた時刻が `client.auth.signOut` / `signInWithOAuth` の呼び出しより前 | `AuthContext.test.tsx`「保存済みの在庫一覧の破棄」 |

**E2E判定:** No
**理由:** Google OAuth を E2E で通せない。消す順序は単体で確かめられる。
**設計への注記:** design.md D7 の「ログイン成功時」に消すのでは間に合わない。OAuth の後は `/auth/callback`（サーバー）から `/stock-items` へ直接移り、そのナビゲーションに SW が保存済み HTML で即答するため、ログイン後の画面のコードが動く前に A の在庫が出る。テストは `signInWithGoogle` で OAuth へ移る前に消すことを求める。

---

#### S-14: グループを切り替えた後は前のグループの在庫は出ない
**Given:** グループ X の一覧を表示し、保存がある
**When:** `switchGroup("g2")` を呼ぶ
**Then:** 保存が消える

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 偽の CacheStorage で保存が消える | `AuthContext.test.tsx` |

**E2E判定:** No
**理由:** 切り替えは AuthContext の関数呼び出しで、単体で確かめられる。

---

#### S-15: デプロイ後の初回表示も保存済みの一覧から出て操作できる
**Given:** 保存済みの一覧がある端末
**When:** 新しいバージョンのデプロイ後に `/stock-items` を開く
**Then:** 保存済みの一覧が即表示され、操作でき、最新に差し替わる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| 手動確認 | 7.2 で、保存がある状態から再ビルド・再起動して開き、表示・操作・差し替えを確かめる | 試作で 2 回再現済み |
| 本番計測 | 8.1 の計測をデプロイ直後の 1 回目にも行う | |
| Frontend Unit | デプロイで保存を消すコードを入れないことは、`clearStockItemsPageCache` の呼び出し元を S-11〜S-14 の経路に限ることで担保する | 既存の `chunkLoadRecovery.test.ts` が自己回復を守る |

**E2E判定:** No
**理由:** 旧 SW から新 SW への世代交代を E2E で再現するのは費用が高い（既存 PWA の S-9/S-10 と同じ判断）。

---

#### S-16: API レスポンスはキャッシュされない / S-17: 静的アセットはキャッシュ優先で返る

変更しない規則。既存の E2E（`service-worker.spec.ts` の S-6、S-7）と `sw.config.test.ts` のソース検査がそのまま守る。

---

#### S-18: /stock-items の HTML はキャッシュから即座に返り、裏で更新される
**Given:** SW が制御し、`pantry-stock-items-page` に `/stock-items` がある
**When:** オンラインで `/stock-items` を開く
**Then:** 保存済み HTML が即座に返り、裏で取り直した正常な応答で保存が更新される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E sw | S-1 と同じテスト（即座に返る） | |
| Frontend Unit | 正常な応答はプラグインが保存を許す（S-3）。検索文字列付きでも `/stock-items` のキー 1 件に保存する（`cacheKeyWillBeUsed`）。`sw.ts` に StaleWhileRevalidate・`pantry-stock-items-page`・`stockItemsPageCachePlugin` があり、NetworkFirst の規則より前にある | `stockItemsPageCache.test.ts`、`sw.config.test.ts`（sw project が CI で走らないための安全網） |
| 手動確認 | 7.2 で認証付きの更新 | |

**E2E判定:** Yes
**理由:** S-1 と同じ。

---

#### S-19: /stock-items の異常な応答でキャッシュは更新されない

S-4 と同じテストで確かめる。

---

#### S-20: /stock-items はオフライン時もキャッシュから返る
**Given:** 保存済みの `/stock-items` がある
**When:** `context.setOffline(true)` で `/stock-items` を開く
**Then:** 保存済み HTML が表示される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E sw | 置いた HTML の目印が表示される | 「オフラインでも保存済みの /stock-items が表示される」 |

**E2E判定:** Yes
**理由:** オフラインの navigation は実ブラウザでしか再現できない。

---

#### S-21: shell HTML はオンライン時に最新を取得する
**Given:** `/stock-items` 以外の HTML（`/health`）
**When:** オンラインで開く
**Then:** NetworkFirst で最新が返り、`pantry-document-pages` が更新される。`pantry-stock-items-page` には入らない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E sw | 既存 S-8 がそのまま守る。加えて `/health` が `pantry-stock-items-page` に入らない | 追加分は今の実装でも通る回帰防止 |
| Frontend Unit | 既存の NetworkFirst のソース検査 | |

**E2E判定:** Yes
**理由:** 既存 S-8 と同じ。

---

#### S-22: shell HTML はオフライン時にキャッシュへフォールバックする

変更しない規則。既存の `sw.config.test.ts`（NetworkFirst と `networkTimeoutSeconds: 3`）が守る。新しい規則を前に置いても、`/stock-items` 以外の document は従来の規則に落ちることを S-21 で見る。

---

### スコープ別検証観点（マトリクス）

| 検証観点 | Frontend Unit | E2E（sw） | 手動 / 本番計測 |
|---------|--------------|-----------|----------------|
| 2 回目は保存済み HTML で即表示 | — | S-1, S-18 | 7.2 / 8.1 |
| 保存してよい応答の判定 | S-3, S-4, S-19 | — | 7.2 |
| 転送で保存を消す | S-4, S-12 | S-4, S-12 | — |
| オフラインで保存から返る | — | S-20 | — |
| 古さの判定と文言 | S-5（境界値） | — | — |
| 印の表示・非表示 | S-2, S-5, S-6, S-8 | — | 7.2 |
| 表示中の操作 | S-7 | — | — |
| マウント直後の取得と順序ガード | S-8, S-9 | — | 8.1 |
| 圏外と拒否の区別 | S-10, S-11, S-12 | — | — |
| サインアウト・ログイン開始・切り替えでの破棄 | S-13, S-14 | — | — |
| デプロイ跨ぎ | （呼び出し元の限定） | — | 7.2 / 8.1 |
| 既存規則（API・静的・他の HTML） | S-16, S-17, S-21, S-22（ソース検査） | S-16, S-17, S-21 | — |

### バックエンドシナリオ

（なし）Go API の変更はない。
