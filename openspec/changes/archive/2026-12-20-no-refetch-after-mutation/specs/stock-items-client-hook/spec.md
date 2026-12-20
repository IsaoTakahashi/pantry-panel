## ADDED Requirements

### Requirement: 変更の成功は応答で一覧に反映し、取得との順序を守る
`handleCreate`・`handleSave`・`handleToggleWantToBuy`・`handleConfirmDelete`・`handleImageSelect` は、API が成功したら `fetchStockItems` を呼ばず、API の応答（作成・更新した商品、削除なら対象の id）で `items` を書き換える MUST。`items` は `sortedAt` の降順（時刻として比較）を保つ MUST。手元の書き換えは、一覧の取得（初回・Realtime の再取得・古い表示時の取得）と同じ順序の基準に乗る MUST。書き換えより前に始めた取得の応答は、後から届いても `items` に反映しない MUST。

#### Scenario: 書き換えより前に始めた取得の応答は捨てる
- **WHEN** Realtime の再取得が始まったあとに商品を作成し、作成した商品が `items` に加わる
- **AND** その後で、作成前に始めた再取得の応答（作成した商品を含まない一覧）が届く
- **THEN** その応答は `items` に反映されず、作成した商品は一覧に残る

#### Scenario: 書き換えと重なった取得があれば取り直して他の端末の変更を失わない
- **WHEN** 他の端末の変更による Realtime の再取得が始まり、その応答が届く前に自分の変更が成功して `items` を書き換える
- **THEN** 書き換えのあとに一覧が取り直され、他の端末の変更と自分の変更の両方が `items` に反映される
- **AND** 重なった取得がなければ取り直さない

#### Scenario: 書き換えのあとに始めた取得の応答は反映する
- **WHEN** 商品を作成して `items` に加わったあと、Realtime の通知で再取得が始まる
- **THEN** その応答で `items` が置き換わる

#### Scenario: 変更の途中でグループが切り替わったら書き換えない
- **WHEN** 商品の変更 API を呼んでいる間に `effectiveGroupId` が別のグループに変わる
- **AND** その後で変更 API が成功する
- **THEN** 切り替え後のグループの `items` は書き換えられない

#### Scenario: 画像付きの作成で画像の更新だけが失敗しても作成した商品は加わる
- **WHEN** 画像付きで `handleCreate` を呼び、商品の作成は成功し、続く画像の更新が失敗する
- **THEN** 作成された商品（画像なし）が `items` に加わる
- **AND** 失敗は今までどおり呼び出し元に伝わる

### Requirement: 古い一覧を表示中の変更は全件を取り直して反映する
古い一覧を表示している間（「◯分前の在庫・更新中」の印が出ている間）に変更 API が成功した場合、`useStockItems` は今までどおり一覧を全件取り直し、その結果で `items` を置き換えて印を消す MUST。この取り直しは一覧の取得と同じ順序の基準に乗る MUST。

#### Scenario: 印が出ている間に削除する
- **WHEN** 古い一覧と印が表示されている間に商品を削除し、API が成功する
- **THEN** 一覧が全件取り直され、その結果で `items` が置き換わる
- **AND** 印が消える

## MODIFIED Requirements

### Requirement: 全 CRUD ハンドラがエラーを error state に反映する
`handleSave`, `handleToggleWantToBuy`, `handleConfirmDelete`, `handleImageSelect`, `handleRenameGroup`, `handleCreateNewGroup` は、API 呼び出しが失敗したときに `error` state をセットする SHALL。成功時は `setError(null)` でエラーをクリアする MUST。`handleCreate` は失敗を `error` state にせず呼び出し元（作成モーダル）へ投げる MUST。

#### Scenario: handleCreate が API エラーで error をセットする
- **WHEN** `handleCreate` が呼ばれ、`createStockItem` が例外を投げる
- **THEN** 例外が呼び出し元に投げられる
- **AND** `items` は変化しない

#### Scenario: handleCreate が成功後に error をクリアする
- **WHEN** `handleCreate` が呼ばれ、`createStockItem` が成功する
- **THEN** 一覧を全件取り直さずに、API が返した商品が `sortedAt` 降順の位置で `items` に加わる

#### Scenario: handleToggleWantToBuy が API エラーで楽観的更新を戻す
- **WHEN** `handleToggleWantToBuy` が呼ばれ、`updateStockItem` が例外を投げる
- **THEN** 楽観的に変更した商品の wantToBuy だけが元の値に戻される
- **AND** その間に `items` に反映された他の商品の変更は残る
- **AND** `error` にエラーメッセージがセットされる

#### Scenario: handleConfirmDelete が API エラーで error をセットする
- **WHEN** `handleConfirmDelete` が呼ばれ、`deleteStockItem` が例外を投げる
- **THEN** `error` にエラーメッセージがセットされる

### Requirement: 削除確認フローが confirmDeleteItem state で管理される
`window.confirm` の代わりに `confirmDeleteItem: StockItem | null` state を使用する SHALL。`handleDelete(item)` は state をセットするだけで削除を実行せず、`handleConfirmDelete()` が実際の削除を行う MUST。

#### Scenario: handleDelete を呼ぶと confirmDeleteItem がセットされる
- **WHEN** `handleDelete(item)` が呼ばれる
- **THEN** `confirmDeleteItem` に該当の item がセットされる
- **AND** 削除 API は呼ばれない

#### Scenario: handleConfirmDelete を呼ぶと削除が実行される
- **WHEN** `handleConfirmDelete()` が呼ばれる
- **THEN** `deleteStockItem` API が呼ばれる
- **AND** 成功後に `confirmDeleteItem` が `null` にリセットされる
- **AND** 一覧を全件取り直さずに、削除した商品が `items` から取り除かれる
