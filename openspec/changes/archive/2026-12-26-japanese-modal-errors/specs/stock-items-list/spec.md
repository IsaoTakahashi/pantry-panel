## MODIFIED Requirements

### Requirement: API error on mutation shows user-facing message
When a CRUD mutation (create / update / delete / image select / group rename / group create) fails, the system SHALL display an error message to the user. Silent failures are NOT acceptable. When want-to-buy toggle, delete, image select, group rename, or group create fails, the system SHALL keep the stock list visible and SHALL show the message in a banner above the list (above the filter bar) with `role="alert"`. The banner SHALL have a close button labeled 「エラーを閉じる」 that hides it. The banner SHALL disappear when a later want-to-buy toggle, delete, image select, group rename, or group create succeeds. Creating or editing an item SHALL NOT clear the banner; creating an item sets it only when the item is created but setting its image fails. A mutation failure SHALL NOT replace the list with 「商品を取得できませんでした」, which is reserved for list fetch failures.

#### Scenario: Create item fails
- **WHEN** the user submits a new item and creating it fails with an error other than 409 (an API error, a network error, or a timeout)
- **THEN** the modal stays open
- **AND** the message 「追加できませんでした」 is displayed in the modal
- **AND** the raw error text from the browser or the API (such as `HTTP 500`, `Failed to fetch`, `signal timed out`) is NOT displayed

#### Scenario: Creating an item succeeds but setting its image fails
- **WHEN** the user submits a new item with an image, the item is created, and the following image update fails
- **THEN** the modal closes and the created item (without the image) is shown in the list
- **AND** a banner with 「商品は追加しましたが、画像を設定できませんでした」 is displayed above the list

#### Scenario: Toggle wantToBuy fails
- **WHEN** the user toggles wantToBuy and the API returns an error
- **THEN** the item's wantToBuy state is reverted to its original value
- **AND** a banner with 「買いたいの切り替えに失敗しました」 is displayed above the list
- **AND** the stock list stays visible

#### Scenario: Delete item fails
- **WHEN** the user confirms deletion and the API returns an error
- **THEN** the item is NOT removed from the list
- **AND** a banner with 「削除できませんでした」 is displayed above the list
- **AND** the stock list stays visible

#### Scenario: Image change fails
- **WHEN** the user selects a new image and the API returns an error
- **THEN** a banner with 「画像を変更できませんでした」 is displayed above the list
- **AND** the stock list stays visible
- **AND** the image selection dialog closes

#### Scenario: User closes the error banner
- **GIVEN** the error banner is displayed
- **WHEN** the user clicks 「エラーを閉じる」
- **THEN** the banner disappears
- **AND** the stock list stays visible

#### Scenario: A later mutation succeeds
- **GIVEN** the error banner is displayed
- **WHEN** the user toggles wantToBuy on an item and the API succeeds
- **THEN** the banner disappears

#### Scenario: An update request that does not respond in 10 seconds fails
- **WHEN** the client sends `PATCH /api/stock-items/:id` (want-to-buy toggle, edit, image change, or the image set right after creating an item) and no response arrives within 10 seconds
- **THEN** the client aborts the request and treats it as a failure, the same as an API error
- **AND** for the want-to-buy toggle, the item's wantToBuy is reverted, the banner 「買いたいの切り替えに失敗しました」 is displayed, the list is refetched, and the item's toggle and delete button become operable again
