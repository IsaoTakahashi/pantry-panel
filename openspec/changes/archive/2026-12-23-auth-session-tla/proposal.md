## Why

認証の判定・強制ログアウト・トークン更新は、事象の順序が入れ替わったときだけ壊れる。実際に #260（`/login` と保護ページの往復ループ）と #309（正規のユーザーが追い出された）が起きた。単体テストは、決めた 1 つの順序しか見ない。TLA+ でモデル化し、TLC にすべての順序を調べさせる（Epic #315 の 1 本目、Issue #317）。

この Issue で、形式手法の共通の置き場所と実行基盤（TLC の実行、期待する判定との照合、実装とのずれの検出、CI）も作る。#350 の ablation の結果を受けて、手順は説明文の skill にせず、スクリプトと CI で強制する。

## What Changes

この change は #317 の 1 段目で、この PR で #317 を閉じる。2 段目（JWKS のモデル化、liveness、NoLeak）は #400 で別の change にする。

- 形式手法の共通の実行基盤 `tools/tla/` を追加する。`tools/<対象>/` ごとに、期待する判定の表と、モデルが対応する実装ファイルのハッシュを持たせる
  - TLC の jar の取得とハッシュ確認
  - 設定ごとの判定（pass / fail / error）と、期待する判定との照合
  - 実装とのずれの検出
- 認証・ログアウトの TLA+ モデル `tools/auth-session/` を追加する。対象は frontend のセッション判定、リダイレクト、強制ログアウトと、ブラウザ側のセッション判定。backend の応答は、トークンの状態に応じて非決定的に選ぶ抽象にする
- 過去の挙動を定数で切り替えた設定で、#260 のループが反例として出ることを確かめる
- CI に workflow `formal.yml` を追加する。判定が期待と違えば失敗し、実装とのずれは警告にする
- `tools/stock-items-sync/` は移行しない。#338 が対象のコードを変えている最中のため、実装に合わせ直すときに移行する

## Capabilities

### New Capabilities

- `formal-verification`: 形式手法のモデルの置き場所、検査の実行、期待する判定との照合、実装とのずれの検出、CI での実行
- `auth-session-model`: 認証・ログアウトの状態遷移モデルが検査する性質と、モデルの妥当性の確認（過去の事故の再現）

### Modified Capabilities

なし（プロダクトの挙動は変えない）

## Impact

- 追加: `tools/tla/`、`tools/auth-session/`、`.github/workflows/formal.yml`
- プロダクトコード（`frontend/`、`backend/`）は変えない。モデルが現行コードで反例を出したら、別の Issue にする
- 依存: tla2tools 1.7.4（`tools/stock-items-sync` と同じ版。ハッシュ固定）、Java は `.mise.toml` の temurin 25
- `useStockItems.ts` には触れない（#338 と並行のため）

## ユーザーシナリオとテスト設計

この change はプロダクトの挙動を変えない。検証の対象は、モデルと検査の基盤そのもの。

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| `tools/tla/check.sh tools/auth-session` | 各設定の判定が期待どおり（現行は pass、過去の挙動は fail） | 走る（`formal.yml`） |
| 基盤の自己テスト `tools/tla/test.sh` | pass・fail・構文エラーの小さなモデルを置き、判定が pass / fail / error に分かれること。期待と違えば非 0 で終わること。対象ファイルのハッシュがずれたら警告し、判定の失敗とは別の終了コードを返すこと | 走る |
| 反例の目視 | #260 の設定の反例が、Issue に書かれた手順（cookie が残る → ブラウザが保護ページへ戻す → 再び `/login`）になっていること | 走らない（PR に反例を貼る） |
