# 変更の失敗で在庫一覧を消さず、一覧の上の帯でエラーを伝える（Issue #379）

## 目的
買いたいの切り替え・削除・画像の変更・グループ名の変更・グループの作成のどれかが失敗すると、今は在庫一覧がまるごと「商品を取得できませんでした」に置き換わる。変更が 1 件失敗しただけで一覧が見えなくなり、メッセージも的外れになる。一覧は残したまま、何が失敗したかを伝える。

## 原因
`useStockItems` の変更ハンドラは、失敗すると一覧の取得と同じ `error` state をセットする。`StockItemsClient` は `error` があると一覧の代わりに「商品を取得できませんでした」を表示する。

## 検討した案
- **採用: A. 一覧の上の帯。** × で閉じるか、次の変更が成功するまで残る。見落としにくい。家族と共有する在庫なので、削除の失敗に気づかないと困る。新しい依存はいらない。
- 見送り: B. 画面下のトースト。数秒で消えるので見落としやすく、新しい部品も要る。
- 見送り: 失敗した商品カードのそばに出す。グループの操作には対応するカードがなく、使えない。

ユーザーが A を選んだ。

## 設計
- `useStockItems` に `mutationError: string | null` と、それを消す `dismissMutationError()` を足す。`error` は一覧の取得の失敗だけに使う。
- 次の 5 つのハンドラは、失敗すると `mutationError` に操作ごとの日本語メッセージを入れる。`error` には触らない。成功すると `mutationError` を null に戻す。（文言は私の案）
  - `handleToggleWantToBuy`：「買いたいの切り替えに失敗しました」（楽観的に変えた値を戻す今の動きはそのまま）
  - `handleConfirmDelete`：「削除できませんでした」
  - `handleImageSelect`：「画像を変更できませんでした」
  - `handleRenameGroup`：「グループ名を変更できませんでした」
  - `handleCreateNewGroup`：「グループを作成できませんでした」
- `StockItemsClient` は、`mutationError` があるとき、一覧の上（FilterBar の上）に帯を出す。`role="alert"` を付け、× ボタン（`aria-label="エラーを閉じる"`）で `dismissMutationError` を呼ぶ。一覧はそのまま表示する。
- 一覧の取得が成功しても `mutationError` は消さない（失敗した操作は、取得し直しても成功したことにならないため）。
- spec `stock-items-list` の「API error on mutation shows user-facing message」と、spec `stock-items-client-hook` の「全 CRUD ハンドラがエラーを error state に反映する」を、上の動きに合わせて書き換える。

## やらないこと
- `handleSave`（編集）は #377 で直すので触らない。`handleCreate` は今どおり作成モーダルに投げる。
- #377 と同じ spec の要件を書き換えるので、後にマージする側で spec の衝突を解消する。
