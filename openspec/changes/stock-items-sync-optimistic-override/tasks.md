## 1. モデル

- [x] 1.1 `StockItemsSync.tla` に `OptimisticOverride`・`MaskNewer`・`tgt`・`Masked`・`Kept` を入れる（D1）
- [x] 1.2 設定を D2 のとおりにし、`CurrentNoOverwriteNoMask` を足す。`expect.tsv` を合わせる
- [x] 1.3 `CurrentNoOverwrite` の反例を、レビューで指摘された手順と `useStockItems.ts` の行で照らす
- [x] 1.4 上書きが自明でないことを確かめる：`applyFetched` だけ・`applyLocal` だけの上書きを外しても fail、両方外すと pass。#424 の経路（保留中の切り替えのコミット済みの書き込みが画面にある間に、変更の応答が届く）に到達する

## 2. 文書と照合

- [x] 2.1 README（動きの説明、対応表の行番号、設定の表、反例、pass が自明でないこと、範囲外の一覧に #396・#421）を直す
- [x] 2.2 `covered.tsv` に `api.ts` を足し、`tools/tla/check.sh --rehash tools/stock-items-sync` する
- [x] 2.3 `tools/tla/check.sh tools/stock-items-sync` が 0、`tools/tla/test.sh` が通る。`openspec validate` を通す

## 3. 仕上げ

- [x] 3.1 コードレビューのサブエージェントで差分を見る
- [x] 3.2 #435 の発見の修正用 Issue を作るかを決める（#441 を作った）
- [ ] 3.3 PR を作り、formal の CI が通ることを確かめる
- [ ] 3.4 ブランチ上で archive する
