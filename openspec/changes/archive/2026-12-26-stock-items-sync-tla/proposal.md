## Why

#318 の TLA+ モデル `tools/stock-items-sync/` は、独自の `check.sh` が `SYNC_COMMIT` との diff で実装とのずれを見ており、CI にも乗っていない（#412）。その後のコードの変更（#378 の手元への反映、#362 のトークン更新で取り直さない変更、#389 の切り替え失敗後の取り直し、1 本の連番）もモデルに入っていない。今のコードについて「処理が落ち着いたら一覧が DB と一致する」が成り立つかを、共通の検査基盤と CI で確かめられるようにする。#319（active group）の前提でもある。

## What Changes

- モデルを今のコードに合わせて作り直す。一覧を「反映済みの書き込みの集合」で表し、手元への反映（`applyLocal`）、買いたいの切り替えの先行反映と失敗時の書き戻し・取り直し、1 本の連番による古い応答の破棄を入れる。トークン更新による取り直しは消す
- `tools/tla/check.sh` の形（`expect.tsv`、`covered.tsv`）に移し、独自の `scripts/check.sh` を消す
- 設定：`Current`（今のコード。既知の発見 #415 で fail、直したら pass に変える）、`CurrentNoOverwrite`（#415 の経路を除いた今のコード、pass）と、過去の挙動を再現する fail の設定（連番なし＝#367 より前（Issue #338）、切り替え失敗後に取り直さない＝#389 の前）、採らなかった案（取得の種類ごとの連番）
- `.github/workflows/formal.yml` に paths と検査の step を足す
- README（実装との対応表、抽象化の前提、反例の要約）を書く
- プロダクトコードは変えない。反例が出たら修正用の Issue を作る

## Capabilities

### New Capabilities
- `stock-items-sync-model`：/stock-items の一覧の再取得・手元への反映・Realtime の通知がどの順序で起きても、処理が落ち着いたら一覧が DB と一致することを TLA+ で確かめる

### Modified Capabilities
（なし）

## Impact

- `tools/stock-items-sync/`（モデル、cfg、`expect.tsv`、`covered.tsv`、README を追加・変更、`scripts/check.sh` を削除）
- `.github/workflows/formal.yml`
- `useStockItems.ts` は `covered.tsv` に入るので、変更すると formal の CI が warning を出す（auth-session でもすでに対象）
