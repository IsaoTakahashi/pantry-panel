## Why

「買いたい」のトグルの PATCH が保留中に、同じ商品の編集（名前・カテゴリ）や画像の変更を保存すると、その応答の商品で一覧の商品が丸ごと置き換わる（`applyMutation` → `applyLocal` → `replaceStockItem`）。編集の PATCH がトグルの PATCH より先にコミットされていれば、応答の `wantToBuy` は押す前の値なので、トグルの応答が届くまで `aria-pressed` が押す前に戻る（#424）。

#413（PR #419）で、保留中の取り直し（`applyFetched`）には押した後の値で `wantToBuy` を上書きする仕組みを入れたが、手元の書き換え（`applyLocal`）には効かず、design.md で Non-Goal として受け入れていた。spec の「保留中は `aria-pressed` が押した後の値を示す」はこの経路で破れる。

## What Changes

- 変更の成功を手元の一覧に反映するとき（`applyLocal`）も、トグルの保留中の商品は `wantToBuy` だけを押した後の値で上書きする。取り直しの反映と同じ上書きを使う
  - 編集・画像の変更で変わった他のフィールドは、応答の値で反映する
  - トグルの PATCH が終わった後（成功・失敗とも）の動きは変えない

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

- `stock-items-list`: Requirement「買いたいリストへのトグル」に、保留中に同じ商品の編集・画像の変更が成功しても押した後の `wantToBuy` を保つシナリオを加える

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`applyLocal` でも上書きする）
- 画面・API・backend への影響なし

## ユーザーシナリオとテスト設計

フロントエンド（`useStockItems`）だけの変更。バックエンドシナリオはなし。シナリオは少ないので `e2e-design.md` には切り出さない。

| ID | 手段 | シナリオ | 確かめること |
|----|------|---------|-------------|
| S-1 | Hook（`useStockItems.mutation.test.ts`） | 砂糖（false）のトグルの保留中に、(a) 砂糖の編集を保存、(b) 砂糖の画像を変更。応答の砂糖は wantToBuy=false で名前／画像が変わっている | 砂糖の wantToBuy は true のまま、名前／画像は応答の値。トグルが成功すると API の値で置き換わる |
| S-2 | Hook | S-1 (a) のあとトグルが失敗する | 砂糖の wantToBuy は押す前の false に戻り、編集した名前は残る |
| S-3 | Hook | 砂糖のトグルの保留中に、醤油の編集を保存（応答の醤油は wantToBuy=false） | 醤油は応答のまま反映され（上書きされない）、砂糖は true のまま |
| S-4 | Integration（`StockItemsClient.test.tsx`） | 画面で砂糖のトグルを押し、保留中に砂糖の編集モーダルから保存する | 砂糖のトグルの `aria-pressed` は "true" のまま、カードの名前は新しい名前 |

- テストは `items`（フック）と `aria-pressed`・表示名（画面）だけを見る。ref は見ない
- RED の確認は今の `main` の `useStockItems.ts` で行う（S-1・S-4 が落ち、S-2・S-3 は今も通る回帰の確認）
- e2e は変えない。保留中に編集を保存する e2e はなく、F-3 は PATCH の完了を待つ
