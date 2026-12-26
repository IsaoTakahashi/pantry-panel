## MODIFIED Requirements

### Requirement: Update stock item
The system SHALL partially update a stock item via `PATCH /api/stock-items/:id`. `sourceUrl` is set only on creation and SHALL NOT be changed by `PATCH`.

#### Scenario: Update name
- **WHEN** a request with a new name is sent for an existing item
- **THEN** the API returns 200 with the updated item
- **AND** updated_at is refreshed
- **AND** sorted_at is NOT changed

#### Scenario: Update category
- **WHEN** a request with a new category is sent for an existing item
- **THEN** the API returns 200 with the updated item
- **AND** updated_at is refreshed
- **AND** sorted_at is NOT changed

#### Scenario: Update wantToBuy to true
- **WHEN** a request with wantToBuy=true is sent for an existing item
- **THEN** the API returns 200 with the updated item
- **AND** updated_at is refreshed
- **AND** sorted_at is updated to now()

#### Scenario: Update wantToBuy to false
- **WHEN** a request with wantToBuy=false is sent for an existing item
- **THEN** the API returns 200 with the updated item
- **AND** updated_at is refreshed
- **AND** sorted_at is NOT changed

#### Scenario: Update sourceUrl
- **WHEN** a request whose body contains a `sourceUrl` key (in any letter case, with a string or null value) is sent for an existing item
- **THEN** the API returns 200 with the updated item, ignoring the `sourceUrl` key like any unknown key
- **AND** the item's `sourceUrl` is not changed
- **AND** the other fields in the body are applied as usual

#### Scenario: Item not found
- **WHEN** a request is sent for a non-existent item ID
- **THEN** the API returns 404 Not Found

#### Scenario: Duplicate name on update
- **WHEN** a request with a name that another item already has is sent
- **THEN** the API returns 409 Conflict with an error message
