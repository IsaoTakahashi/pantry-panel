## Why

ログイン済みで在庫一覧を開いてから最初の在庫が出るまで、本番（デスクトップ、Service Worker あり）で中央値 221ms かかる（2026-12-19 計測、7 回）。目標はその 10 分の 1 の約 22ms で、Go API が warm でも 25〜50ms かかるため、ネットワークを待つ限り届かない。2 回目以降の表示は端末内に残した前回の HTML で先に描き、最新の在庫は裏で取り直す（Issue #360）。

## What Changes

- Service Worker は `/stock-items` の HTML を、キャッシュがあればそれを即座に返し、裏でネットワークから取り直して次回用に保存する（stale-while-revalidate）。`/stock-items` 以外のページは今の NetworkFirst のまま
- キャッシュに保存するのは、在庫が入った正常な `/stock-items` の応答だけにする
- SSR は描画した時刻を HTML に埋め込む。画面はその時刻が一定以上前なら「古い在庫を表示中」と判断する
- 古い在庫を表示中は、ヘッダーの小さなバッジ（スピナーと「◯分前」）、ヘッダー直下の細い読み込みバー、一覧の減光で示す。画面側の在庫取得で最新が届いたら消す。圏外で取得できない間は出し続ける
- 古い在庫を表示したら、Realtime の接続を待たずにすぐ最新の在庫を取りに行く
- サインアウト、ユーザーの交代、グループの切り替えのときに、保存した `/stock-items` の HTML を消す
- 最新の取得が認証・所属の理由で拒否されたら（401/403、または裏の HTML 取得がログイン画面・グループなし画面への転送になる）、保存した HTML を消し、ログイン画面またはグループなし画面へ移す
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
