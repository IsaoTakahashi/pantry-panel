## Why

`/stock-items` で自分の変更（作成・保存・画像の変更・買いたいの切り替え）の応答を待っている間に、他の端末が同じ商品へ書き込み、その変更を Realtime の通知による取得が先に画面へ出すことがある。その後で自分の応答が届くと、`applyLocal` が応答の行（自分の書き込みの時点の行）で商品を置き換え、他の端末の変更が画面から消える（Issue #415）。作成では、作成の直後に他の端末が消した商品が画面に戻る。進行中の取得が無いので取り直しも起きず、次の通知か再読み込みまで直らない。DB は正しい。

`applyLocal` の取り直しの判定（#371、#378）は、応答の時点で進行中の取得があるかしか見ていない。応答を待っている間にすでに反映された取得が、応答より新しい行を運んでいた場合を見ていない。#412 の TLA+ モデル（`tools/stock-items-sync/`）の `Current` が反例として示している。

## What Changes

- 変更を送る直前に、それまでに反映した取得の数を覚える。応答を手元に反映するとき、その間に取得が 1 つでも反映されていたら、反映のあとに一覧を取り直す（Issue の表にない案 C。ユーザー承認済み）
- 数えるのは取得の反映（`applyFetched` で捨てられなかったもの）だけで、自分の変更の反映は数えない。取得と重ならない変更、続けて行う自分の変更では、今までどおり取り直さない（#371）
- 応答時点で進行中の取得があれば取り直す、という今の判定はそのまま残す
- 古い一覧の表示中の変更（#397）は今までどおり常に取り直すので変えない
- TLA+ モデルに同じ判定を加え、`Current` を pass に変える。今の挙動は `Incident415` として fail を期待して残す

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「変更の成功は応答で一覧に反映し、取得との順序を守る」に、応答を待つ間に取得が反映されていたら取り直すことを加える
- `stock-items-sync-model`: `Current` を pass に変え、今までの挙動を `Incident415`（fail）として加える。`CurrentNoOverwrite` は #415 の取り直しを外した設定として残す

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`applyFetched`、`applyLocal`、`applyMutation`、5 つの変更ハンドラ）とテスト
- `tools/stock-items-sync/`（モデル、cfg、expect.tsv、README）と `.github/workflows/formal.yml` の対象（cfg の名前を変えるなら）
- TLA+ の `covered.tsv`（`auth-session`、`active-group`）が `useStockItems.ts` を対象にしているので、ずれを確かめて記録し直す。`stock-items-sync` は #435（`withOptimisticWantToBuy` がモデルに無い）の対応待ちで記録し直さない
- PR #437（#397）の上に積む。#437 のマージ後に main へ rebase する

## ユーザーシナリオとテスト設計

テスト設計サブエージェントが埋める。
