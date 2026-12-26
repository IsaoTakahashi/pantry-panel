## MODIFIED Requirements

### Requirement: 全 CRUD ハンドラがエラーを error state に反映する
`handleToggleWantToBuy`, `handleConfirmDelete`, `handleImageSelect`, `handleRenameGroup`, `handleCreateNewGroup` は、API 呼び出しが失敗したときに `error` state を変えず、操作ごとのメッセージを `mutationError` state にセットする SHALL。メッセージは次のとおりとする: `handleToggleWantToBuy` は「買いたいの切り替えに失敗しました」、`handleConfirmDelete` は「削除できませんでした」、`handleImageSelect` は「画像を変更できませんでした」、`handleRenameGroup` は「グループ名を変更できませんでした」、`handleCreateNewGroup` は「グループを作成できませんでした」。これらのハンドラは成功時に `mutationError` を null に戻す MUST。`dismissMutationError` は `mutationError` を null に戻す MUST。`effectiveGroupId` が変わったら `mutationError` を null に戻す MUST。一覧の取得の成功は `mutationError` を変えない MUST。`handleCreate` と `handleSave` は失敗を `error` state にせず呼び出し元（作成モーダル・編集モーダル）へ投げる MUST。ただし `handleCreate` で商品の作成が成功し、続く画像の更新だけが失敗したときは、投げずに `mutationError` に「商品は追加しましたが、画像を設定できませんでした」をセットする MUST。`handleSave` は成功時に `setError(null)` でエラーをクリアする MUST。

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
- **AND** `mutationError` に「買いたいの切り替えに失敗しました」がセットされる
- **AND** `error` は変化しない

#### Scenario: handleConfirmDelete が API エラーで error をセットする
- **WHEN** `handleConfirmDelete` が呼ばれ、`deleteStockItem` が例外を投げる
- **THEN** `mutationError` に「削除できませんでした」がセットされる
- **AND** `error` は変化しない
- **AND** 削除しようとした商品は `items` に残る

#### Scenario: 変更の成功で mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** 5 つのハンドラのいずれかが呼ばれ、API 呼び出しが成功する
- **THEN** `mutationError` は null になる

#### Scenario: dismissMutationError で mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** `dismissMutationError` が呼ばれる
- **THEN** `mutationError` は null になる

#### Scenario: グループを切り替えると mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** `effectiveGroupId` が別のグループに変わる
- **THEN** `mutationError` は null になる

#### Scenario: 一覧の取得の成功では mutationError は消えない
- **GIVEN** `mutationError` がセットされている
- **WHEN** Realtime の通知などで一覧を取り直し、取得が成功する
- **THEN** `mutationError` は変化しない

#### Scenario: handleSave が API エラーを呼び出し元に投げる
- **WHEN** `handleSave` が呼ばれ、`updateStockItem` が例外を投げる
- **THEN** 例外が呼び出し元に投げられる
- **AND** `error` state はセットされない
- **AND** `items` は変化しない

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
- **AND** `handleCreate` は例外を投げずに終わる（作成モーダルは閉じる）
- **AND** `mutationError` に「商品は追加しましたが、画像を設定できませんでした」がセットされる
