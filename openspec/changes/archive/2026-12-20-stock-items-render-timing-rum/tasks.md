## 1. DB とバックエンド

- [x] 1.1 `backend/db/migrations/012_create_render_timings.sql` を追加する（RLS 有効、ポリシーなし）。Testcontainers の Postgres に適用して、列と RLS が有効であることを `repository` のテストで確認する
- [x] 1.2 範囲検証（0 以下・120000 超・デバイス区分）の table-driven テストを先に書き、検証関数を実装して通ることを確認する
- [x] 1.3 範囲検証に Go のファジング `FuzzValidateRenderTiming` を追加する。`go test` で通常実行でき、`go test -fuzz=FuzzValidateRenderTiming -fuzztime=30s` で失敗が出ないことを確認する。不変条件は「受理された値は必ず範囲内」「panic しない」。fuzz ターゲット内で DB やコンテナを起動しない
- [x] 1.4 `repository` に `RenderTimingRepository`（insert）を追加し、実 Postgres で保存できることをテストで確認する
- [x] 1.5 `handler` に `POST /api/render-timings` を追加する。正常で 201、範囲外・欠落・不正なデバイス区分で 400 となるテストが通ることを確認する
- [x] 1.6 `main.go` に `jwtOnlyMW` でルートを登録し、トークンなしで 401 になるテストが通ることを確認する
- [x] 1.7 anon ロールでは `render_timings` の insert も select も拒否されることを、Testcontainers の Postgres で確認する

## 2. フロントエンド

- [x] 2.1 計測の判定ロジック（デバイス区分・PWA・Service Worker）を純粋関数として切り出し、coarse/fine、standalone、controller の有無の組み合わせをユニットテストで確認する
- [x] 2.2 収集の状態遷移を fast-check の状態遷移テスト（ランダムなイベント列と参照モデルの突き合わせ）で先に書く。操作は「FCP 到着・非表示・再描画・クライアント遷移・送信失敗」。不変条件は「送信は 1 ページロードにつき 1 回以下」「最初の URL が `/stock-items` 以外なら 0 回」「FCP 前に非表示になったら 0 回」
- [x] 2.3 2.2 を満たす収集フックを実装し、テストが通ることを確認する
- [x] 2.4 `lib/api.ts` に `keepalive` 付きの送信関数を追加する。失敗しても例外を投げないことをテストで確認する
- [x] 2.5 `StockItemsClient` からフックを呼び、既存のテストと `npm run lint` / `npx tsc --noEmit` が通ることを確認する

## 3. 実ブラウザでの検証

- [x] 3.1 `playwright.config.ts` に WebKit のプロジェクトを追加する（`render-timing.spec.ts` だけを実行）。`npx playwright test --project=<名前> --list` で対象が 1 ファイルであることを確認する
- [x] 3.2 `e2e/render-timing.spec.ts` を追加する。`/stock-items` を開き、`POST /api/render-timings` が 1 回だけ送られ、3 値が正の数で `fcpMs >= responseStartMs` を満たすことを、Chromium（`mock`）と WebKit の両方で確認する。レスポンスのステータスは検証しない（テスト用 DB に 012 が未適用でも通るようにするため）
- [x] 3.3 `.github/workflows/e2e.yml` に WebKit のプロジェクトを実行するステップを追加し、PR の GitHub Actions で通ることを確認する

## 4. 運用と完了確認

- [x] 4.1 `docs/operations.md` に、マイグレーション適用の手順と、p50・p75・件数を出す SQL を追記する。SQL をテストデータで実行して結果を確認する
- [x] 4.2 新規ファイルだけにミューテーションテスト（Stryker、Go は対象外）を 1 回実行し、生き残ったミュータントの内容を PR に書く。テストの追加が必要なら追加する。CI には入れない（結果: 83% → 92%。残りの 11 件は同値または二重の防御で、内容は PR に記載）
- [x] 4.3 PR を作り、GitHub Actions（frontend / backend / e2e）がすべて通ることを確認する
- [x] 4.4 本番に 012 を適用してからマージし、実機で `/stock-items` を開いて、行が保存されることを SQL で確認する（2026-12-20 に確認。id 156〜160。ただし CI の E2E 由来とみられる行が混ざる。#368）
