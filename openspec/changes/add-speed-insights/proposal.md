## Why

在庫一覧の「ページにアクセスしてから在庫が表示されるまで（ログイン済み）」を 10 倍速くする取り組み（Issue #360）を始める。今ある数字は、開発機のヘッドレス Chrome で測った値だけである（2026-12-19、Service Worker あり、88 件で中央値 221ms）。ユーザーが実際に使う iPhone の PWA で、どれだけ時間がかかっているかの分布は取れていない。変更前の実ユーザーの数字を先に貯めておかないと、#360 の効果を実機で示せない（Issue #359）。

## What Changes

- `@vercel/speed-insights` を依存に追加し、ルート layout に `<SpeedInsights />` を置く
- 本番の実ユーザーの Web Vitals（LCP・FCP・TTFB・INP・CLS）が、ページ（ルート）ごとに Vercel Speed Insights に記録されるようにする
- Vercel プロジェクトで Speed Insights を有効にする（管理画面の操作。ユーザーが行う）

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `production-frontend-runtime`: 本番の実ユーザーの表示性能を Vercel Speed Insights で記録する Requirement を追加する

## Impact

- コード: `frontend/package.json`、`frontend/src/app/layout.tsx`（関連テスト `layout.test.tsx`）
- 配信される JS: Speed Insights のスクリプト（`/_vercel/speed-insights/script.js`）がページの読み込み後に非同期で読み込まれる。在庫の初期表示（SSR の HTML）には乗らない
- Service Worker: `/_vercel/*` はどのキャッシュ規則にも該当せず、ネットワークにそのまま通る
- 費用: Hobby プランの Speed Insights の無料枠内で収まる想定（家庭用の小規模トラフィック）
- Go API・DB・Supabase: 変更なし

## ユーザーシナリオとテスト設計

この変更でユーザーに見える振る舞いは「在庫一覧が今までどおり速く出る」ことだけで、計測データは Vercel にしか届かない。そこで、自動テストでは「今までどおり表示される・壊れない」を既存テストで守り、「Vercel に記録される」は本番での手動確認とする。

新しい自動テストは書かない。`<SpeedInsights />` が layout に含まれることを Unit で確かめる案は、実装の配置をなぞるだけで、記録されるかどうかは何も保証しないので採らない（`RootLayout` は `headers()`/`cookies()` を読む async Server Component で、Unit で描画するにはモックが多く要る点も理由。なお既存の `layout.test.tsx` の中身は `PreconnectLinks` のテストで、`RootLayout` は描画していない）。

### フロントエンドシナリオ

#### サマリ
| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | JS 無効でも在庫一覧が初期 HTML だけで表示される（計測が初期表示を妨げない） | Mock | E2E（既存） |
| S-2 | 計測を入れてもアプリの全画面が今までどおり動く | Mock | E2E（既存の全 spec） |
| S-3 | 本番で在庫一覧を開くと、その表示が `/stock-items` として Vercel Speed Insights に記録される | 本番 | 手動確認 |
| S-4 | PWA（Service Worker あり）でも計測の送信が妨げられない | 本番 | 手動確認 |

#### S-1: JS 無効でも在庫一覧が初期 HTML だけで表示される
**Given:** ログイン済みで、テスト用グループに在庫が 1 件ある
**When:**  JavaScript 無効のブラウザで `/stock-items` を開く
**Then:**  その在庫が初期 HTML の描画だけで表示される（計測用スクリプトを読み込まなくても、読み込めなくても変わらない）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock | `e2e/ssr-stock-items.spec.ts` の「JS実行前の初期HTMLに商品名が含まれる」がそのまま通る | 既存テスト。変更しない |

**E2E判定:** Yes（既存テストの回帰確認）
**理由:** 「初期 HTML だけで在庫が見える」は JS 無効のブラウザでしか確かめられない。新規テストは不要。

---

#### S-2: 計測を入れてもアプリの全画面が今までどおり動く
**Given:** ルート layout に `<SpeedInsights />` が入った状態の dev サーバー
**When:**  既存の E2E（ログイン、在庫の登録・編集・フィルタなど）を実行する
**Then:**  すべて今までどおり通る。Cache Components の検証や、ルーティング hook に起因するエラーで画面が壊れない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock | `--project=mock` の全 spec が通る | 既存テスト。dev モード（`NODE_ENV` が development / test）の `<SpeedInsights />` は `https://va.vercel-scripts.com/v1/speed-insights/script.debug.js` を読み込む。パッケージ（@vercel/speed-insights 2.1.1）のソースで確認済み。そのスクリプトは値を `console.log` に出すだけで、`sendBeacon`・`fetch` による送信を持たない（2026-12-19 に取得して確認） |
| ビルド | `npm run build` が通る（Cache Components のビルド時の検証を含む） | design.md の Risks に対応 |

**E2E判定:** Yes（既存テストの回帰確認）
**理由:** layout はすべての画面に入るため、壊れたときの影響は全画面に出る。既存の E2E 全体が最も広い回帰の網になる。新規テストは不要。

---

#### S-3: 本番で在庫一覧の表示が `/stock-items` として記録される
**Given:** 本番にデプロイ済みで、Vercel の管理画面で Speed Insights が有効
**When:**  ログイン済みのユーザーが本番で `/stock-items` を開き、しばらく操作してからタブを閉じる（またはバックグラウンドにする）
**Then:**  `/_vercel/speed-insights/vitals` への送信が成功し（2xx）、Vercel の Speed Insights 画面に `/stock-items` のルートで LCP・FCP・TTFB などが表示される

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| 手動（本番） | デスクトップの Chrome の DevTools（Network）で、`/_vercel/speed-insights/script.js` がページの読み込み後に読み込まれ、`/_vercel/speed-insights/vitals` への送信が 2xx で返ることを見る | tasks.md 3.2 |
| 手動（本番） | 数時間〜1 日後、Vercel の Speed Insights 画面で、ルート `/stock-items` にデータが入っていることを見る | 実ユーザーの数字が貯まり始めたことの確認 |

**E2E判定:** No（手動確認）
**理由:** 送信は本番（Speed Insights が有効な Vercel の環境）でしか起きない。dev ではデバッグ用スクリプトになり Vercel に送信しないため、Mock では確かめられない。Preview は Speed Insights の有効化がマージ後なので、PR の時点では確かめられない。届いたかどうかの最終判定は Vercel の画面で行うしかない。

---

#### S-4: PWA（Service Worker あり）でも計測の送信が妨げられない
**Given:** 本番の `/stock-items` を一度開いて Service Worker が登録済み
**When:**  再読み込みして `/stock-items` を開く
**Then:**  `/_vercel/speed-insights/script.js` と `/_vercel/speed-insights/vitals` が Service Worker のキャッシュから返されず、ネットワークに届いて成功する

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| 手動（本番） | DevTools の Network で、上の 2 つのリクエストが「(ServiceWorker)」のキャッシュ応答になっておらず、2xx で返ることを見る | iPhone の PWA の数字が S-3 の画面に出ていれば、実機でも届いていると判断する |

**E2E判定:** No（手動確認）
**理由:** `sw` プロジェクトの E2E は localhost の本番ビルドで動くが、`/_vercel/*` は Vercel のプラットフォームだけが返すため、localhost では送信先がない。S-3 と同じ手順の中で確かめられる。

---

### バックエンドシナリオ

なし（Go API・DB は変更しない）。
