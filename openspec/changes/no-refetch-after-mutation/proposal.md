## Why

在庫を登録・編集・削除・画像変更・買いたい切り替えすると、今は API の成功を待ってから在庫一覧を全件取り直し、その応答が届くまでモーダルが閉じない。変更 API はすでに変わった 1 件を返しているので、取り直しを待つ 1 往復は不要である。一覧表示を 10 倍速くする取り組み（#360）の続きとして、この往復をなくす（Issue #371）。

## What Changes

- 作成・編集・画像変更・削除・買いたい切り替えが成功したら、API の応答（作成・更新した 1 件、削除なら id）で手元の一覧を書き換える。全件の取り直しはしない
- 並び順はサーバーと同じ `sortedAt` の降順を手元で保つ。買いたいを true にした商品は先頭に移る（今と同じ見た目）
- 買いたい切り替えが失敗したときは、一覧全体ではなくその 1 件だけをもとに戻す
- 手元の書き換えも、取得と同じ通し番号に乗せる。書き換えより前に始めた取得の応答が後から届いても捨て、一覧がもとに戻らないようにする（#338 の共有番号を手元の書き換えにも広げる）
- 変更の途中でグループが切り替わっていたら、手元の書き換えはしない
- 古い一覧を表示している間（「◯分前の在庫・更新中」の印が出ている間）の変更だけは、今までどおり全件を取り直して反映し、印を消す
- Realtime の通知で全件を取り直す動きは変えない。自分の変更も通知で戻り、裏で全件を 1 回取得する

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-client-hook`: 変更ハンドラの成功時は再取得ではなく応答で `items` を更新する。手元の書き換えと取得の順序（共有の通し番号、グループ切り替え、古い表示中の扱い）。買いたい切り替え失敗時は対象の 1 件だけ戻す
- `stock-items-list`: 「買いたいリストへのトグル」の成功時に一覧を再取得せず、応答で並び替える
- `stock-item-edit`: 「商品情報編集の送信」の成功時に一覧を再取得せず、応答で置き換える（並び順は変わらない）

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（変更ハンドラ、通し番号）と、一覧を書き換える小さな純粋関数
- 既存のユニットテスト（`useStockItems*.test.ts`、`StockItemsClient*.test.tsx`）で、変更後の `fetchStockItems` 呼び出しを前提にしたものを書き換える
- E2E の既存シナリオ（登録・編集・買いたい・削除・画像）は振る舞いが同じなのでそのまま通る想定
- API、バックエンド、Realtime の購読は変えない。依存の追加なし

## ユーザーシナリオとテスト設計

本変更はフロントエンド（`useStockItems` と一覧を書き換える純粋関数）だけの変更で、API 契約は変えない。

- **フロントエンドシナリオ**: 3 つの delta spec の 22 Scenario（`stock-items-client-hook` 11 件、`stock-items-list` 8 件、`stock-item-edit` 3 件）を S-1〜S-22 に対応づける。どの Scenario にも検証手段が 1 つ以上ある
- **バックエンドシナリオ**: なし

### 検証の手段と前提

| 手段 | 何を見るか | CI で走るか |
|------|-----------|------------|
| Frontend Unit（vitest）純粋関数 | `stockItemsList.test.ts`。追加・置き換え・削除で `sortedAt` 降順を保つこと、桁数の違う時刻を時刻として比べること、同じ時刻の既存の商品の順序を保つこと、同じ id の追加は置き換えになること | 走る |
| Frontend Unit（vitest）hook | `useStockItems.mutation.test.ts`。変更の成功で `fetchStockItems` を呼ばず応答で `items` が変わること、取得との順序、グループ切り替え、古い表示中の取り直し、買いたい切り替え失敗時の戻し方 | 走る |
| Frontend Unit（vitest）既存 | 変えない振る舞い（カードの表示、モーダルのエラー表示、削除確認）の回帰防止 | 走る |
| E2E（Playwright、既存） | 登録・編集・削除・画像変更・他の端末への反映が実ブラウザで今までどおり動くこと。新しい spec は足さない | 走る（`mock` / `preview`） |

#### 実装との約束（テストが前提にする名前）

- 純粋関数は `frontend/src/app/stock-items/stockItemsList.ts` に置き、`addStockItem(items, item)`、`replaceStockItem(items, item)`、`removeStockItem(items, id)` を export する。どれも新しい配列を返し、引数の配列は変えない
- 同じ時刻の商品の間のどこに新しい商品を入れるか、`replaceStockItem` に一覧にない id を渡したときの扱いは決めない（テストでも固定しない）

#### E2E を足すか

足さない。E2E で見えるのは「変更が一覧に出る」ことで、取り直しの有無や応答の前後はブラウザでは再現が難しい。応答の順序は deferred で hook の単体テストに固定する。体感（取り直しを待たずにモーダルが閉じる）は tasks 4.3 の preview での確認で見る。

### フロントエンドシナリオ

#### サマリ

| # | spec | Scenario | スコープ | 検証 |
|---|------|---------|---------|------|
| S-1 | client-hook | 書き換えより前に始めた取得の応答は捨てる | Unit | `useStockItems.mutation.test.ts`「書き換えより前に始めた Realtime の再取得の応答は、後から届いても捨て、作成した商品は残る」 |
| S-2 | client-hook | 書き換えのあとに始めた取得の応答は反映する | Unit | 同「書き換えのあとに始めた Realtime の再取得の応答は反映する」 |
| S-3 | client-hook | 変更の途中でグループが切り替わったら書き換えない | Unit | 同「handleCreate: 切り替え後のグループの一覧に、前のグループで作成した商品は加わらない」「handleConfirmDelete: 切り替え後のグループの一覧は書き換えない」 |
| S-4 | client-hook | 画像付きの作成で画像の更新だけが失敗しても作成した商品は加わる | Unit | 同「handleCreate（画像あり）: 画像の更新だけが失敗しても…」 |
| S-5 | client-hook | 印が出ている間に削除する | Unit | 同「印が出ている間に削除すると、一覧が全件取り直された結果に置き換わり、印が消える」 |
| S-6 | client-hook | handleCreate が API エラーで error をセットする（名前は既存のまま。中身は呼び出し元へ投げる） | Unit | `useStockItems.test.ts`「handleCreate が API エラーを caller に re-throw する」（既存。items が変わらないこと） |
| S-7 | client-hook | handleCreate が成功後に error をクリアする（名前は既存のまま。中身は商品が加わる） | Unit + E2E | `useStockItems.mutation.test.ts`「handleCreate: 作成した商品が sortedAt 降順の位置に加わり、一覧は取り直さない」「handleCreate（画像あり）: 画像の更新の応答で置き換えた商品が加わり…」、`stockItemsList.test.ts` の `addStockItem`、E2E `stock-items.spec.ts`「商品を登録して削除できる」 |
| S-8 | client-hook | handleToggleWantToBuy が API エラーで楽観的更新を戻す | Unit | `useStockItems.mutation.test.ts`「失敗までの間に Realtime の再取得で他の商品が変わっていても、その変更は残り、対象の wantToBuy だけが戻る」「他に変更がなければ、押す前の一覧に戻りエラーが出る」 |
| S-9 | client-hook | handleConfirmDelete が API エラーで error をセットする | Unit | `useStockItems.test.ts`「handleConfirmDelete が API エラーで error をセットする」（既存） |
| S-10 | client-hook | handleDelete を呼ぶと confirmDeleteItem がセットされる | Unit | `useStockItems.test.ts`「handleDelete を呼ぶと confirmDeleteItem がセットされる」（既存） |
| S-11 | client-hook | handleConfirmDelete を呼ぶと削除が実行される | Unit + E2E | `useStockItems.mutation.test.ts`「handleConfirmDelete: 削除した商品が取り除かれ、確認が閉じ、一覧は取り直さない」、`stockItemsList.test.ts` の `removeStockItem`、E2E `stock-items.spec.ts`「商品を登録して削除できる」 |
| S-12 | list | トグルボタンが常に表示される | Unit | `ItemCard.test.tsx` / `ItemCardSimple.test.tsx` の aria-pressed のテスト（既存） |
| S-13 | list | wantToBuy=false のときの視覚状態 | Unit | `ItemCard.test.tsx`「wantToBuy=falseのときトグルボタンがaria-pressed=falseで表示される」（既存） |
| S-14 | list | wantToBuy=true のときの視覚状態 | Unit | `ItemCard.test.tsx`「wantToBuy=trueのときトグルボタンがaria-pressed=trueで表示され…」「…text-blue-500 クラスが付く」（既存） |
| S-15 | list | wantToBuy を true にすると先頭に移動する | Unit | `useStockItems.mutation.test.ts`「handleToggleWantToBuy（true にする）: 応答の sortedAt で先頭に移り、一覧は取り直さない」、`stockItemsList.test.ts`「sortedAt が新しくなっていれば、降順の位置（先頭）に移す」 |
| S-16 | list | wantToBuy を false にしても順序は変わらない | Unit | `useStockItems.mutation.test.ts`「handleToggleWantToBuy（false にする）: 位置は変わらず…」、`stockItemsList.test.ts`「sortedAt が変わっていなければ、同じ位置で中身だけ置き換える」 |
| S-17 | list | トグルは編集モーダルを開かない | Unit | `ItemCard.test.tsx`「トグルボタンをクリックすると onToggleWantToBuy が呼ばれ、onEdit は呼ばれない」（既存） |
| S-18 | list | トグル成功で削除ボタンの有効/無効が切り替わる | Unit + E2E | `StockItemsClient.test.tsx`「トグルボタンをクリックするとwantToBuyが反転し一覧が更新される」（既存）、`ItemCard.test.tsx`「wantToBuy=true のとき削除ボタンが disabled になる」、E2E `realtime-sync.spec.ts`「Context A で wantToBuy トグル → Context B で aria-pressed が変化する」 |
| S-19 | list | トグルの失敗は対象の商品だけをもとに戻す | Unit | S-8 と同じテスト |
| S-20 | edit | 編集の成功 | Unit + E2E | `useStockItems.mutation.test.ts`「handleSave: 応答の商品で同じ位置のカードが置き換わり、一覧は取り直さない」、`StockItemsClient.test.tsx`「カードをクリックして編集すると一覧が更新される」、E2E `stock-items.spec.ts`「商品の名前を編集できる」「商品のカテゴリを編集できる」 |
| S-21 | edit | 重複名のエラー | Unit | `EditItemModal.test.tsx`「重複エラーでエラーメッセージが表示される」（既存） |
| S-22 | edit | その他のエラー | Unit | `useStockItems.test.ts`「handleSave が API エラーで error をセットする」（既存） |

画像変更（`handleImageSelect`）は spec の Scenario ではないが、Requirement「変更の成功は応答で一覧に反映し…」の対象なので、`useStockItems.mutation.test.ts`「handleImageSelect: 応答の商品で置き換わり、画像の編集が閉じ、一覧は取り直さない」と E2E `image-selection.spec.ts`「画像を選択するとカードに画像が表示される」で確かめる。

---

#### S-1: 書き換えより前に始めた取得の応答は捨てる
**Given:** 一覧を表示していて、Realtime の再取得が始まっている（応答は未着）
**When:** 商品を作成して `items` に加わったあと、作成前に始めた再取得の応答（作成した商品を含まない）が届く
**Then:** その応答は捨てられ、作成した商品は残る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 再取得を deferred で止め、作成後に解決しても `items` が作成後の一覧のまま。`fetchStockItems` は初回と再取得の 2 回だけ | 今の実装は作成後に取り直すため失敗する |

**E2E判定:** No
**理由:** 応答の順序をブラウザで確実に入れ替えるのは難しい。hook の単体テストで固定できる。

#### S-3: 変更の途中でグループが切り替わったら書き換えない
**Given:** group-1 の一覧を表示している
**When:** 作成（または削除）の API を待っている間に group-2 に切り替わり、その後で API が成功する
**Then:** group-2 の一覧は変わらない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | 作成・削除を deferred で止めて `rerender` でグループを変え、解決後も `items` が group-2 の一覧のまま | — |

**E2E判定:** No

#### S-5: 印が出ている間に削除する
**Given:** 保存済みの古い一覧と印（`staleAgeMs` が非 null）を表示していて、マウント時の最新の取得は未着
**When:** 商品を削除し、API が成功する
**Then:** 全件を取り直した結果で `items` が置き換わり、`staleAgeMs` が null になる

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `fetchStockItems` が 2 回目に呼ばれ、その結果が `items` になり、`staleAgeMs` が null | 今の実装は取り直すが印を消さないため失敗する |

**E2E判定:** No

#### S-8 / S-19: 買いたい切り替えの失敗は対象の商品だけを戻す
**Given:** 一覧を表示している
**When:** 買いたいを押し（楽観的に切り替わる）、API の応答を待つ間に Realtime の再取得で別の商品の名前が変わり、その後で API が失敗する
**Then:** 押した商品の wantToBuy だけが押す前に戻り、別の商品の名前の変更は残る。エラーが出る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | `items` が「再取得の結果 + 対象の wantToBuy を戻したもの」と一致し、`error` がセットされる | 今の実装は押す前の一覧全体に戻すため失敗する |

**E2E判定:** No

#### S-15: wantToBuy を true にすると先頭に移動する
**Given:** 一覧の末尾に wantToBuy=false の商品がある
**When:** 買いたいを押し、API が新しい `sortedAt`（小数点以下の桁数が他と違う時刻）を返す
**Then:** 一覧を取り直さずに、その商品が先頭に来る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit（hook） | `items` が `[応答の商品, ...残り]` になり、`fetchStockItems` は初回の 1 回だけ | — |
| Frontend Unit（純粋関数） | `replaceStockItem` が `sortedAt` の新しい商品を先頭に移す。`"…00Z"` と `"…00.5Z"` のように文字列の順と時刻の順が食い違う組でも時刻の順になる | — |

**E2E判定:** No
**理由:** 並びの位置は応答の `sortedAt` だけで決まり、単体で確かめられる。トグルそのものは既存 E2E（S-18）が通る。
