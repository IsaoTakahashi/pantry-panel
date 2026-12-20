## Why

アクセストークン（寿命 48 時間、開いている間は自動で延長）の期限が切れたまま圏外でアプリを開くと、「ログインが必要です」が出て、#360 で保存した在庫一覧も古さの印も見えない（Issue #374）。2 日以上開かずに、電波の弱い店内で在庫を確かめる場面で起きる。圏外でも保存済みの一覧を見せるという #360 の約束が、この場面だけ破れている。

## What Changes

- 起動時のトークン更新がネットワークの失敗で失敗したとき（保存したセッションは残っている）、「セッションが圏外で未確認」として扱い、保存済みの一覧と古さの印を出す。グループなし画面へは移らない
- 未確認の間は、通信が戻ったとき・画面が表示に戻ったときにトークンの更新をやり直す。通れば普段どおりに戻り、拒否されたらログインが必要な表示にする
- 保存したセッションがないときと、更新が拒否されたときは、今までどおりログインが必要な表示にする

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-cached-display`: 「期限切れのトークンで圏外から開いても保存済みの一覧を出す」を追加する

## Impact

- `frontend/src/contexts/AuthContext.tsx`（未確認の状態、`INITIAL_SESSION` の null の扱い、更新のやり直し）
- `frontend/src/components/AuthGuard.tsx`（未確認のときに中身を出す）
- 既存の `refreshAccessToken()`（`frontend/src/lib/supabaseClient.ts`）を使う。依存の追加なし。バックエンドの変更なし
- 未確認の間の書き込みと、その失敗表示は扱わない（#379）

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`AuthContext`・`AuthGuard`）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: delta spec `stock-items-cached-display` の 5 Scenario を S-1〜S-5 に対応づける。どの Scenario にも検証手段が 1 つ以上ある
- **バックエンドシナリオ**: なし

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）つないだ状態 | `src/app/stock-items/offlineExpiredSession.integration.test.tsx`（新規）。本物の `AuthProvider`・`AuthGuard`・`StockItemsClient` をつなぎ、Supabase クライアントだけを差し替える。`getSession` は `{ session: null, error: new AuthRetryableFetchError(...) }` を返し、`INITIAL_SESSION` を `null` で届ける。保存済みの HTML と同じ props（`initialItems`・`renderedAt` 5 分前・`initialGroupId="g1"`・`initialAuthenticated`）で描画し、DOM（一覧の商品名、古さの印、「ログインが必要です」）と `/no-group` への移動を見る | 走る |
| Frontend Unit（vitest）既存 | `offlineGroups.integration.test.tsx`（#360 の所属の未確定）、`AuthContext.test.tsx`・`AuthGuard.test.tsx` の回帰防止。`AuthContext.test.tsx`「getSession が一時障害（retryable）でセッション無しで解決しても /login へ遷移しない」は変更後も通る | 走る |

`AuthRetryableFetchError` は `@supabase/supabase-js` から本物のインスタンスを使う。`isAuthRetryableFetchError` は `__isAuthError` を見るため、名前だけのオブジェクトでは判定を通らない。`getSession` がこの形を返すことは、auth-js 2.120.0 の `__loadSession` で確認した（更新が失敗し、保存されたセッションも期限切れなら `{ session: null, error }` を返す）。

#### E2E を足すか

足さない。`sw` project の保存済みの HTML は `<main id="planted">` だけの差し込みで、React が hydrate しないため `AuthGuard` が動かない。本物の一覧を保存させるにはログイン済みの状態（`sw` project は storageState を持たない）と、期限切れの本物の Supabase セッションが要る。得るものに比べて重い。設計書の「ブラウザでの再現はテスト設計で行う」は、本物の `AuthRetryableFetchError` の経路を通すつないだ状態の単体テストで代える。実機での確認が要るなら、3.x で手で確かめる（端末の時計を進めるか、48 時間以上開かずに機内モードで開く）。

### フロントエンドシナリオ

#### サマリ

| # | spec | Scenario | スコープ | 検証 |
|---|------|---------|---------|------|
| S-1 | cached-display | 期限切れのトークンで圏外から開くと保存済みの一覧と印が出る | Unit | 「「ログインが必要です」を出さず、保存済みの一覧と古さの印を出し、/no-group へ移らない」「INITIAL_SESSION(null) が getSession の解決より先に届いても、保存済みの一覧を出す」（新規） |
| S-2 | cached-display | 通信が戻るとトークンを更新して最新に差し替える | Unit | 「online / visibilitychange でトークンの更新が通ると、所属と在庫を取り直して最新に置き換え、印が消える」（新規、`it.each`） |
| S-3 | cached-display | 更新が拒否されたらログインが必要な表示になる | Unit | 「通信が戻ってトークンの更新が拒否されたら、ログインが必要な表示になる」（新規） |
| S-4 | cached-display | まだ圏外ならそのまま待つ | Unit | 「画面が表示に戻っても更新がまだ通信エラーなら、保存済みの一覧と印を出したまま待つ」（新規） |
| S-5 | cached-display | 保存したセッションがなければログインが必要な表示になる | Unit | 「今までどおりログインが必要な表示になり、更新のやり直しもしない」（新規、回帰の確認。変更の前後どちらでも通る） |

---

#### S-1: 期限切れのトークンで圏外から開くと保存済みの一覧と印が出る
**Given:** 保存済みの一覧（醤油）と推測グループ g1 で描画する。`getSession` は `{ session: null, error: AuthRetryableFetchError }` を返す
**When:** `getSession` が解決し、`INITIAL_SESSION` が `null` で届く（逆の順でも）
**Then:** 「ログインが必要です」は出ず、醤油と古さの印が出る。`/no-group` へ移らない。在庫は取りに行かない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | 「ログインが必要です」が無い、「醤油」がある、印（`role="status"` の「◯分前」）がある、`push` が呼ばれない、`fetchStockItems` が呼ばれない | `initialAuthenticated` があると `loading` の間は今の実装でも中身が出るため、起動を最後まで進めてから見る。今の実装は「ログインが必要です」が出るため失敗する |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

#### S-2: 通信が戻るとトークンを更新して最新に差し替える
**Given:** S-1 の状態。`refreshAccessToken` は、本物と同じく `TOKEN_REFRESHED` を新しいセッションで届けてから `refreshed` を返す。所属は g1、在庫は味噌を返す
**When:** `online` を送る（または `visibilitychange` を送る）
**Then:** 新しいトークンで所属を取り、一覧が味噌に置き換わり、印が消える。「ログインが必要です」は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | `refreshAccessToken` が呼ばれる、`fetchMyGroups` が新しいトークンで呼ばれる、「味噌」があり「醤油」が無い、印が無い | 今の実装はやり直さず「ログインが必要です」のままなので、「味噌」が見つからず失敗する |

**E2E判定:** No

#### S-3: 更新が拒否されたらログインが必要な表示になる
**Given:** S-1 の状態。`refreshAccessToken` は `denied` を返す
**When:** `online` を送る
**Then:** 「ログインが必要です」が出て、一覧は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | `refreshAccessToken` が呼ばれる、「ログインが必要です」がある、「醤油」が無い | 今の実装は最初から「ログインが必要です」が出ているので、`refreshAccessToken` が呼ばれないことで失敗する |

**E2E判定:** No

#### S-4: まだ圏外ならそのまま待つ
**Given:** S-1 の状態。`refreshAccessToken` は `offline` を返す
**When:** `visibilitychange` を送る
**Then:** 保存済みの一覧と印が出たまま。在庫は取りに行かない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | `refreshAccessToken` が 1 回呼ばれる、S-1 と同じ表示 | やり直しをしない実装で通らないよう、呼ばれたことも見る。今の実装は呼ばれないため失敗する |

**E2E判定:** No

#### S-5: 保存したセッションがなければログインが必要な表示になる
**Given:** 保存済みの一覧と推測グループで描画する。`getSession` は `{ session: null, error: null }` を返す
**When:** 起動を終え、`online` を送る
**Then:** 「ログインが必要です」が出て、一覧は出ない。`refreshAccessToken` は呼ばれない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | 「ログインが必要です」がある、「醤油」が無い、`refreshAccessToken` が呼ばれない | 回帰の確認。今の実装でも通る |

**E2E判定:** No
