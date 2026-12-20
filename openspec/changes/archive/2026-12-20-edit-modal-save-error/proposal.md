## Why

商品の編集で保存に失敗すると、モーダルが閉じ、在庫一覧がまるごと「商品を取得できませんでした」に置き換わる。名前の重複（409）でも「その商品は登録済みです」が出ず、spec `stock-item-edit`（エラーをモーダル内に出し、閉じない）を満たしていない（Issue #377）。原因は `handleSave` が失敗をページ全体の `error` に入れ、呼び出し元に投げ直さないこと。

## What Changes

- `handleSave` は、保存の失敗をページの `error` に入れず、呼び出し元（編集モーダル）に投げ直す。`handleCreate` と同じ形にする
- 編集モーダルの既存の処理（409 なら「その商品は登録済みです」、それ以外ならメッセージ）が動き、モーダルは閉じず、在庫一覧も残る
- 成功時の動き（#371 の応答による書き換え、`setError(null)`）は変えない

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「全 CRUD ハンドラがエラーを error state に反映する」で、`handleSave` を `error` state をセットするハンドラから外し、失敗を呼び出し元へ投げると定める

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`handleSave` の catch）
- `useStockItems.test.ts`「handleSave が API エラーで error をセットする」を新しい振る舞いに合わせる
- `StockItemsClient` でつないだ状態のテストを足す（409 とその他のエラーでモーダル内にメッセージが出て閉じず、一覧が残る）
- 別 Issue #379: 買いたいの切り替え・削除・画像の変更の失敗で一覧が置き換わる件は扱わない

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems.handleSave`）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: delta spec `stock-items-client-hook` の 5 Scenario と、`stock-item-edit` の「編集の成功」「重複名のエラー」「その他のエラー」の計 8 件を S-1〜S-8 に対応づける。どの Scenario にも検証手段が 1 つ以上ある
- **バックエンドシナリオ**: なし

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）hook | `useStockItems.test.ts`。`handleSave` の失敗が呼び出し元に投げられ、`error` が null のまま、`items` と `editingItem` が変わらないこと | 走る |
| Frontend Unit（vitest）つないだ状態 | `StockItemsClient.test.tsx`。hook と `EditItemModal` をつないだまま、`updateStockItem` を `HTTP 409` / `HTTP 500` で失敗させ、ダイアログ内にメッセージが出てモーダルが閉じず、カード（`article`）が残り「商品を取得できませんでした」が出ないこと | 走る |
| Frontend Unit（vitest）既存 | 変えない振る舞い（作成・削除・買いたい切り替えのエラー、編集成功時の置き換え、モーダル単体のエラー表示）の回帰防止 | 走る |
| E2E（Playwright、既存） | 編集の成功が実ブラウザで今までどおり動くこと。新しい spec は足さない | 走る（`mock` / `preview`） |

#### E2E を足すか

足さない。失敗時の表示は hook とモーダルをつないだ `StockItemsClient` の単体テストで、実際の DOM（ダイアログ、カード）を見て確かめられる。E2E で 409 を出すには既存商品と同名にする手順とデータの準備が要り、得るものに比べて重い。

### フロントエンドシナリオ

#### サマリ

| # | spec | Scenario | スコープ | 検証 |
|---|------|---------|---------|------|
| S-1 | client-hook | handleCreate が API エラーで error をセットする（中身は呼び出し元へ投げる） | Unit | `useStockItems.test.ts`「handleCreate が API エラーを caller に re-throw する（ページレベル error はセットしない）」（既存） |
| S-2 | client-hook | handleCreate が成功後に error をクリアする | Unit | `useStockItems.test.ts`「handleCreate が成功すると items が更新され error が null になる」、`useStockItems.mutation.test.ts` の handleCreate のテスト（既存） |
| S-3 | client-hook | handleToggleWantToBuy が API エラーで楽観的更新を戻す | Unit | `useStockItems.test.ts`「handleToggleWantToBuy が API エラーで楽観的更新を戻す」、`useStockItems.mutation.test.ts` の切り替え失敗のテスト（既存） |
| S-4 | client-hook | handleConfirmDelete が API エラーで error をセットする | Unit | `useStockItems.test.ts`「handleConfirmDelete が API エラーで error をセットする」（既存） |
| S-5 | client-hook | handleSave が API エラーを呼び出し元に投げる | Unit | `useStockItems.test.ts`「handleSave が API エラーを呼び出し元に投げ、ページの error はセットせず編集中の商品を保つ」（既存テスト「handleSave が API エラーで error をセットする」を書き換え） |
| S-6 | edit | 編集の成功 | Unit + E2E | `useStockItems.mutation.test.ts`「handleSave: 応答の商品で同じ位置のカードが置き換わり、一覧は取り直さない」、`StockItemsClient.test.tsx`「カードをクリックして編集すると一覧が更新される」、`EditItemModal.test.tsx`「送信成功で onSave が呼ばれ onClose が呼ばれる」、E2E `stock-items.spec.ts`「商品の名前を編集できる」「商品のカテゴリを編集できる」（すべて既存） |
| S-7 | edit | 重複名のエラー | Unit | `StockItemsClient.test.tsx`「編集の保存が 409（重複名） で失敗するとモーダル内にエラーが出て閉じず、一覧が残る（#377）」（新規）、`EditItemModal.test.tsx`「重複エラーでエラーメッセージが表示される」（既存） |
| S-8 | edit | その他のエラー | Unit | `StockItemsClient.test.tsx`「編集の保存が その他のエラー で失敗するとモーダル内にエラーが出て閉じず、一覧が残る（#377）」（新規） |

---

#### S-5: handleSave が API エラーを呼び出し元に投げる
**Given:** 一覧を表示していて、商品の編集を開いている
**When:** `handleSave` を呼び、`updateStockItem` が失敗する
**Then:** `handleSave` の Promise が同じエラーで reject され、`error` は null のまま、`items` は変わらず、`editingItem` は開いた商品のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（hook） | `rejects.toBe(saveError)`、`error` が null、`items` が初回の一覧、`editingItem` が開いた商品 | 今の実装は失敗を握りつぶして resolve するため失敗する |

**E2E判定:** No
**理由:** hook の返す Promise はブラウザから見えない。見える結果は S-7 / S-8 で確かめる。

#### S-7: 重複名のエラー
**Given:** 一覧（醤油・味噌）を表示している
**When:** 醤油のカードから編集を開き、名前を「味噌」に変えて保存し、`updateStockItem` が `HTTP 409` で失敗する
**Then:** ダイアログ内に「その商品は登録済みです」が出て、ダイアログは開いたまま入力値も残る。カードは 2 件とも残り、「商品を取得できませんでした」は出ない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | `within(dialog)` でメッセージ、`getAllByRole("article")` が 2 件、「商品を取得できませんでした」が無い | 今の実装はモーダルが閉じるため失敗する（`Unable to find role="dialog"`） |

**E2E判定:** No
**理由:** hook とモーダルをつないだ単体テストで、ユーザーに見える DOM をそのまま確かめられる。

#### S-8: その他のエラー
**Given:** S-7 と同じ
**When:** 保存で `updateStockItem` が `HTTP 500` で失敗する
**Then:** ダイアログ内に「HTTP 500」（エラーのメッセージ）が出て、ほかは S-7 と同じ

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（つないだ状態） | S-7 と同じテスト（`it.each`）で、メッセージだけを変える | 今の実装はモーダルが閉じるため失敗する |

**E2E判定:** No
