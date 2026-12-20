## Why

買いたいの切り替え・削除・画像の変更・グループ名の変更・グループの作成のどれかが失敗すると、在庫一覧がまるごと「商品を取得できませんでした」に置き換わる（Issue #379）。変更が 1 件失敗しただけで一覧が見えなくなり、メッセージも的外れになる。原因は、変更ハンドラが一覧の取得と同じ `error` state に失敗を入れていること。

## What Changes

- `useStockItems` に、変更の失敗だけを表す `mutationError` と、それを消す `dismissMutationError` を足す。`error` は一覧の取得の失敗だけに使う
- 上の 5 つのハンドラは、失敗すると操作ごとの日本語メッセージを `mutationError` に入れ、成功すると消す
- `StockItemsClient` は、`mutationError` があるとき一覧の上に帯（`role="alert"`、× で閉じる）を出し、一覧は表示したままにする
- `handleSave` と `handleCreate`（どちらもモーダルに投げる。`handleSave` は #377 で対応済み）は変えない

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 「全 CRUD ハンドラがエラーを error state に反映する」で、5 つのハンドラの失敗を `error` ではなく `mutationError` に入れると定める
- `stock-items-list`: 「API error on mutation shows user-facing message」で、変更の失敗は一覧を残したまま一覧の上の帯に出すと定める

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（5 つのハンドラの catch、新しい state）
- `frontend/src/app/stock-items/StockItemsClient.tsx`（帯の表示）
- `useStockItems.test.ts` / `useStockItems.mutation.test.ts` の、失敗時に `error` がセットされることを確かめるテストを新しい振る舞いに合わせる
- #377（#380 でマージ済み）と同じ spec 要件を書き換えるため、その内容（`handleSave` は投げる）を含めた

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems` と `StockItemsClient`）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: 2 つの delta spec の 13 Scenario（`stock-items-client-hook` 7 件、`stock-items-list` 6 件）を S-1〜S-13 に対応づける。どの Scenario にも検証手段が 1 つ以上ある
- **バックエンドシナリオ**: なし

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts` の「変更の失敗は mutationError に操作ごとの文言で入り、error は変えない」。5 つのハンドラそれぞれで、失敗の文言・`error` が null のまま・一覧が残ること、失敗のあとの成功で消えること、`dismissMutationError`、Realtime の再取得の成功で消えないこと。`useStockItems.test.ts` / `useStockItems.mutation.test.ts` の既存の失敗テストは、`error` ではなく `mutationError` を確かめるよう書き換える | 走る |
| Frontend Unit（vitest）`StockItemsClient` | `StockItemsClient.test.tsx` の「StockItemsClient: 変更の失敗は一覧を残したまま帯で知らせる」。API をモックし、カードの操作から帯（`role="alert"`）が出ること、一覧（商品カード）が残り「商品を取得できませんでした」が出ないこと、帯が検索欄と一覧より前にあること、×（「エラーを閉じる」）と次の成功で消えること | 走る |
| Frontend Unit（vitest）既存 | `handleCreate` と作成モーダルの失敗表示、`handleSave` の失敗（#377 で別に扱う）、一覧の取得の失敗で「商品を取得できませんでした」が出ること。変えない振る舞いの回帰防止 | 走る |
| E2E（Playwright、既存） | 登録・編集・削除・画像変更が実ブラウザで今までどおり動くこと。新しい spec は足さない | 走る（`mock` / `preview`） |

#### 実装との約束（テストが前提にする名前）

- `useStockItems` の戻り値に `mutationError: string | null` と `dismissMutationError: () => void` を足す。読み込み直後の `mutationError` は `null`
- 帯は `role="alert"` の要素 1 つで、文言を中に持ち、`aria-label="エラーを閉じる"` のボタンを中に持つ。モーダルを閉じている間、ページに他の `role="alert"` は出さない
- 帯は DOM 上で検索欄（FilterBar）と商品カードより前に置く
- 同じ文言で 2 回続けて失敗したとき・別の操作で続けて失敗したときに文言をどう重ねるか（上書きか）は決めない（テストでも固定しない）

#### E2E を足すか

足さない。`specs/testing-strategy.md` の Q1（ブラウザを起動しないと検証できないか）に No。確かめたいのは「失敗が state のどこに入り、どの枝が描かれるか」で、`StockItemsClient` を API モックで描けば、カードを押してから帯が出て一覧が残るまでをユーザーの操作どおりに RTL で確かめられる。E2E でも `page.route` で PATCH / DELETE を失敗させれば作れる（`auth.spec.ts` に前例がある）が、得られるのは同じ DOM の確認で、実バックエンドの共有データを使う E2E の実行時間と不安定さを増やすほどの差はない。実ブラウザでの見た目（帯の位置・色）は tasks の preview での確認で見る。

足す案（参考）: `stock-items.spec.ts` に「買いたいの切り替えの PATCH を `page.route` で 500 にすると帯が出て一覧が残り、× で消える」を 1 本足す。CSS で帯が隠れる・重なるといった、RTL では見えない崩れを拾える。必要ならレビューで判断する。

### フロントエンドシナリオ

#### サマリ

| # | spec | Scenario | スコープ | 検証 |
|---|------|---------|---------|------|
| S-1 | client-hook | handleCreate が API エラーで error をセットする（名前は既存のまま。中身は呼び出し元へ投げる） | Unit | `useStockItems.test.ts`「handleCreate が API エラーを caller に re-throw する（ページレベル error はセットしない）」（既存） |
| S-2 | client-hook | handleCreate が成功後に error をクリアする（名前は既存のまま。中身は商品が加わる） | Unit + E2E | `useStockItems.mutation.test.ts`「handleCreate: 作成した商品が sortedAt 降順の位置に加わり、一覧は取り直さない」（既存）、E2E `stock-items.spec.ts`「商品を登録して削除できる」（既存） |
| S-3 | client-hook | handleToggleWantToBuy が API エラーで楽観的更新を戻す | Unit | `useStockItems.mutation.test.ts`「失敗までの間に Realtime の再取得で他の商品が変わっていても、その変更は残り、対象の wantToBuy だけが戻る」「他に変更がなければ、押す前の一覧に戻りエラーが出る」、`useStockItems.test.ts`「handleToggleWantToBuy が API エラーで楽観的更新を戻す」（いずれも書き換え）、`useStockItems.mutation.test.ts`「handleToggleWantToBuy: 失敗すると mutationError に「買いたいの切り替えに失敗しました」が入り、error は null のまま、一覧は残る」（新規） |
| S-4 | client-hook | handleConfirmDelete が API エラーで error をセットする | Unit | `useStockItems.test.ts`「handleConfirmDelete が API エラーで mutationError をセットし、error は変えず、商品は残る」「handleConfirmDelete が API エラーで confirmDeleteItem を null にリセットする」（書き換え）、`useStockItems.mutation.test.ts`「handleConfirmDelete: 失敗すると mutationError に「削除できませんでした」が入り…」（新規） |
| S-5 | client-hook | 変更の成功で mutationError が消える | Unit | `useStockItems.mutation.test.ts`「$name: 失敗のあとに同じ操作が成功すると mutationError が消える」（5 ハンドラ分）、「別の操作の成功でも mutationError が消える（削除の失敗のあとに買いたいの切り替えが成功）」（新規） |
| S-6 | client-hook | dismissMutationError で mutationError が消える | Unit | `useStockItems.mutation.test.ts`「dismissMutationError で mutationError が消える」（新規） |
| S-7 | client-hook | 一覧の取得の成功では mutationError は消えない | Unit | `useStockItems.mutation.test.ts`「Realtime の通知で一覧を取り直して成功しても、mutationError は消えない」（新規） |
| S-8 | list | Create item fails | Unit | `StockItemsClient.test.tsx`「商品作成が失敗した場合はフィルターが維持されモーダルが開いたままになる」（既存。モーダル内にエラーが出る） |
| S-9 | list | Toggle wantToBuy fails | Unit | `StockItemsClient.test.tsx`「買いたいの切り替えが失敗すると、一覧の上に帯が出て一覧は残る」（新規） |
| S-10 | list | Delete item fails | Unit | `StockItemsClient.test.tsx`「削除が失敗すると、帯が出て商品は一覧に残る」（新規） |
| S-11 | list | Image change fails | Unit | `StockItemsClient.test.tsx`「画像の変更が失敗すると、帯が出て一覧は残る」（新規。画像選択のダイアログが閉じることも見る）、`useStockItems.test.ts`「handleImageSelect が API エラーで mutationError をセットし、error は変えない」（`imageEditingItem` が null になることも見る） |
| S-12 | list | User closes the error banner | Unit | `StockItemsClient.test.tsx`「「エラーを閉じる」を押すと帯が消え、一覧は残る」（新規） |
| S-13 | list | A later mutation succeeds | Unit | `StockItemsClient.test.tsx`「帯が出たあと、買いたいの切り替えが成功すると帯が消える」（新規） |
| S-14 | client-hook | グループを切り替えると mutationError が消える | Unit | `useStockItems.mutation.test.ts`「グループを切り替えると mutationError が消える」（新規） |

グループ名の変更・グループの作成（`handleRenameGroup` / `handleCreateNewGroup`）の失敗は spec の Scenario にはないが、Requirement の対象なので、`useStockItems.test.ts` の各「…が API エラーで mutationError をセットし、error は変えない」（書き換え）と `useStockItems.mutation.test.ts` の `it.each` で確かめる。帯の表示は S-9〜S-11 と同じ仕組みなので `StockItemsClient` では足さない。

---

#### S-3〜S-4（と 5 ハンドラの失敗）: 変更の失敗は mutationError に入り、error は変わらない
**Given:** 一覧を表示している
**When:** 5 つのハンドラのいずれかを呼び、API が例外を投げる
**Then:** `mutationError` に操作ごとの文言が入り、`error` は null のまま、`items` は押す前の一覧のまま

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | ハンドラごとに API を `mockRejectedValueOnce`、`mutationError` が固定文言、`error` が null、`items` が `serverList` | 今の実装は `error` に `err.message` を入れるので失敗する |

**E2E判定:** No
**理由:** hook の戻り値だけで決まる。

#### S-5: 変更の成功で mutationError が消える
**Given:** あるハンドラが失敗して `mutationError` が入っている
**When:** 同じハンドラ（または別のハンドラ）を呼び、API が成功する
**Then:** `mutationError` は null

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 失敗 → 文言が入ったことを確かめてから成功 → null。前提の確認を挟むので、`mutationError` がないだけで通ることはない | — |

**E2E判定:** No
**理由:** S-13 で画面上の振る舞いも確かめる。

#### S-6: dismissMutationError で mutationError が消える
**Given:** `mutationError` が入っている
**When:** `dismissMutationError` を呼ぶ
**Then:** `mutationError` は null、`items` は変わらない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 上のとおり | — |

**E2E判定:** No
**理由:** S-12 で画面上の振る舞いも確かめる。

#### S-7: 一覧の取得の成功では mutationError は消えない
**Given:** `mutationError` が入っている
**When:** Realtime の通知で一覧を取り直し、成功する
**Then:** `items` は取り直した一覧になり、`mutationError` は変わらない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | Realtime のコールバックを呼び、`items` が新しい一覧になるのを待ってから（`fetchStockItems` が 2 回）`mutationError` を確かめる | 取得を実際に反映させてから見るので、取得が走らずに通ることはない |

**E2E判定:** No
**理由:** Realtime の通知を任意の時点で起こすのはブラウザでは難しく、hook の単体テストで固定できる。

#### S-9〜S-11: 切り替え・削除・画像の変更が失敗すると、一覧の上に帯が出て一覧は残る
**Given:** 一覧を表示している
**When:** 醤油の「want to buy」を押す／醤油を削除して「確認」を押す／醤油の「画像を設定」から候補を選ぶ。API はエラーを返す
**Then:** `role="alert"` の帯に操作ごとの文言が出る。醤油と味噌のカードは残り、「商品を取得できませんでした」は出ない。画像の変更では、画像選択のダイアログ（`aria-modal`）が閉じ、帯がその裏に隠れない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | API の呼び出しを確かめてから帯を探す（失敗が操作まで届いていることを示す）。切り替えでは、帯が検索欄と商品カードより DOM 上で前にあること、`aria-pressed` が false に戻ることも見る | 今の実装は一覧が「商品を取得できませんでした」に置き換わるので失敗する。削除は `wantToBuy: false` の醤油で行う（味噌は削除ボタンが無効） |

**E2E判定:** No
**理由:** 上の「E2E を足すか」のとおり。

#### S-12: User closes the error banner
**Given:** 切り替えの失敗で帯が出ている
**When:** 帯の中の「エラーを閉じる」を押す
**Then:** 帯が消え、一覧は残る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 上のとおり | — |

**E2E判定:** No
**理由:** 同上。

#### S-13: A later mutation succeeds
**Given:** 切り替えの失敗で帯が出ている
**When:** もう一度「want to buy」を押し、API が成功する
**Then:** 帯が消え、一覧は残る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `updateStockItem` を 1 回目失敗・2 回目成功にし、2 回呼ばれたあと帯がないこと | — |

**E2E判定:** No
**理由:** 同上。
