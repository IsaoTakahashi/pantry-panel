## Why

グループ・メンバー・招待・在庫のデータモデルと、公開 API ロールの権限・RLS には、SQL の制約だけでは見えにくい穴がある。#429（`groups` の RLS の漏れ）はその一例だった。また、招待には取り消しと人数の上限が無く、仕様が決まっていなかった。#320 でこれらを Alloy でモデル化し、決めた仕様に穴が無いことと、今のコードがどこまで満たすかを確かめる。

## What Changes

- Alloy 6 の検査基盤 `tools/alloy/`（jar の取得とハッシュの確認、`exec` の出力から各コマンドの判定を読んで期待と比べる、`covered.tsv` による実装とのずれの検出、自己テスト）を作る。ずれの検出は `tools/tla/check.sh` と共通にする
- モデル `tools/alloy/group-data/`（予定の名前）を作る
  - テーブル（`groups`、`group_members`、`invitations`、`stock_items`）と外部キー・cascade・一意性
  - 公開 API ロールの権限と RLS（005、007、010、011、013）、Go API の `RequireGroup`
  - 操作（グループの作成・削除、招待の作成・受け入れ・取り消し、在庫の追加）を、トランザクションの段階に分けて交互に進める
- 今のコードを表す設定と、#320 で決めた招待の仕様（#431 で実装）を表す設定の両方を検査する
- `.github/workflows/formal.yml` に Alloy の job を足す
- #320 で決めた仕様（招待の取り消しと人数の上限、owner、グループの削除）を、モデルの spec と #431 に記録する

## Capabilities

### New Capabilities
- `group-data-model`: グループ・招待・在庫のデータモデルと権限を Alloy で検査し、決めた仕様を記録する

### Modified Capabilities
- `formal-verification`: TLA+ に加えて Alloy のモデルも同じ規約（期待の判定、実装とのずれの警告、CI）で検査する

## Impact

- 新規: `tools/alloy/`、`tools/alloy/group-data/`、`openspec/specs/group-data-model/`
- 変更: `.github/workflows/formal.yml`、`tools/tla/check.sh`（ずれの検出を共通化する場合）
- プロダクトコードは変えない。今のコードで反例が出たら Issue にする
