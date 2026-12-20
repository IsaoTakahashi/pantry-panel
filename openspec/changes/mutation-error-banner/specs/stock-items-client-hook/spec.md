## MODIFIED Requirements

### Requirement: 全 CRUD ハンドラがエラーを error state に反映する
`handleToggleWantToBuy`, `handleConfirmDelete`, `handleImageSelect`, `handleRenameGroup`, `handleCreateNewGroup` は、API 呼び出しが失敗したときに `error` state を変えず、操作ごとのメッセージを `mutationError` state にセットする SHALL。メッセージは次のとおりとする: `handleToggleWantToBuy` は「買いたいの切り替えに失敗しました」、`handleConfirmDelete` は「削除できませんでした」、`handleImageSelect` は「画像を変更できませんでした」、`handleRenameGroup` は「グループ名を変更できませんでした」、`handleCreateNewGroup` は「グループを作成できませんでした」。これらのハンドラは成功時に `mutationError` を null に戻す MUST。`dismissMutationError` は `mutationError` を null に戻す MUST。`effectiveGroupId` が変わったら `mutationError` を null に戻す MUST。一覧の取得の成功は `mutationError` を変えない MUST。`handleCreate` と `handleSave` は失敗を `error` state にせず呼び出し元（作成モーダル・編集モーダル）へ投げる MUST。`handleSave` は成功時に `setError(null)` でエラーをクリアする MUST。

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
