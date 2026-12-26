## MODIFIED Requirements

### Requirement: API error on mutation shows user-facing message
When a CRUD mutation (create / update / delete / image select / group rename / group create) fails, the system SHALL display an error message to the user. Silent failures are NOT acceptable. When want-to-buy toggle, delete, image select, group rename, or group create fails, the system SHALL keep the stock list visible and SHALL show the message in a banner above the list (above the filter bar) with `role="alert"`. The banner SHALL have a close button labeled 「エラーを閉じる」 that hides it. The banner SHALL disappear when a later mutation succeeds. A mutation failure SHALL NOT replace the list with 「商品を取得できませんでした」, which is reserved for list fetch failures.

#### Scenario: Create item fails
- **WHEN** the user submits a new item and the API returns an error
- **THEN** the modal closes (or stays open based on implementation)
- **AND** an error message is displayed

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

