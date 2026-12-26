## Why

表示中のグループ（active group）は、cookie `pantry-panel-active-group`、localStorage `pantry-panel:active-group-id`、タブごとの React の state（`group`、`initialGroupId`）の 3 か所に重ねて持っている。そのうえ、所属一覧が確定する前に推測のグループで在庫を取りにいく（先行取得）。脱退・グループの削除・別アカウントでの再ログイン・複数タブ・所属取得の失敗が重なったとき、値が最終的に正しく揃うか、脱退したグループを使い続けないか、確定後の失敗が隠れないかを、モデル検査で確かめる（#319）。

## What Changes

- TLA+ モデル `tools/active-group/` を追加し、`tools/tla/check.sh` と `formal.yml` に乗せる
- 対象：`serverAuthBootstrap.ts`（SSR が cookie から `initialGroupId` を渡す）、`AuthContext.tsx`（`applyGroups`、`loadGroups`、`switchGroup`、`signOut`、`SIGNED_OUT`、所属未確定のときの取り直し）、`StockItemsClient.tsx`（`effectiveGroupId`、403 で所属を取り直す）、`useStockItems.ts`（先行取得の失敗の抑制と確定後の再試行）、`AuthGuard.tsx`（所属なしで `/no-group`）
- 在庫の取得は「成功／403／通信失敗」の結果だけに抽象化する。応答の順序は `tools/stock-items-sync` が扱う
- 反例が出たら修正用の Issue を作る。プロダクトコードは変えない

## Capabilities

### New Capabilities
- `active-group-model`：active group の決定ロジックを TLA+ でモデル化し、値の収束、脱退したグループや他アカウントのグループを使い続けないこと、確定後の取得失敗が必ず表示されることを確かめる

### Modified Capabilities
（なし）

## Impact

- 追加：`tools/active-group/`（モデル、cfg、`expect.tsv`、`covered.tsv`、README）
- 変更：`.github/workflows/formal.yml`
- `useStockItems.ts`、`AuthContext.tsx`、`StockItemsClient.tsx` などは他のモデルでも `covered.tsv` に入っている。変更すると formal の CI が warning を出す（失敗はしない）
