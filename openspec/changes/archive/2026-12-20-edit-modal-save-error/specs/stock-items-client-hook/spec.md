## MODIFIED Requirements

### Requirement: 全 CRUD ハンドラがエラーを error state に反映する
`handleToggleWantToBuy`, `handleConfirmDelete`, `handleImageSelect`, `handleRenameGroup`, `handleCreateNewGroup` は、API 呼び出しが失敗したときに `error` state をセットする SHALL。成功時は `setError(null)` でエラーをクリアする MUST。`handleCreate` と `handleSave` は失敗を `error` state にせず呼び出し元（作成モーダル・編集モーダル）へ投げる MUST。`handleSave` は成功時に `setError(null)` でエラーをクリアする MUST。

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

#### Scenario: handleSave が API エラーを呼び出し元に投げる
- **WHEN** `handleSave` が呼ばれ、`updateStockItem` が例外を投げる
- **THEN** 例外が呼び出し元に投げられる
- **AND** `error` state はセットされない
- **AND** `items` は変化しない
