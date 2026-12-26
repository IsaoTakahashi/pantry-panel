# stock-items-api Specification

## Purpose
TBD - created by archiving change phase1-stock-items-crud. Update Purpose after archive.

## Requirements

### Requirement: List stock items
The system SHALL return all stock items ordered by sorted_at descending via `GET /api/stock-items`, including `sourceUrl` in each item.

#### Scenario: Empty list
- **WHEN** no stock items exist in the database
- **THEN** the API returns 200 with an empty array `[]`

#### Scenario: Multiple items
- **WHEN** stock items exist in the database
- **THEN** the API returns 200 with all items ordered by sorted_at descending
- **AND** each item includes id, name, category, imageUrl, wantToBuy, sourceUrl, createdAt, updatedAt, sortedAt
- **AND** `sourceUrl` is `null` for items not registered via URL

### Requirement: Create stock item
The system SHALL create a new stock item via `POST /api/stock-items` with name, category, optional wantToBuy, and optional sourceUrl.

#### Scenario: Successful creation
- **WHEN** a valid request with name and category is sent
- **THEN** the API returns 201 with the created item
- **AND** the item has wantToBuy=false, imageUrl=null, sourceUrl=null, and generated id/timestamps
- **AND** sorted_at is set to the creation time

#### Scenario: Successful creation with wantToBuy=true
- **WHEN** a valid request with name, category, and wantToBuy=true is sent
- **THEN** the API returns 201 with the created item
- **AND** the item has wantToBuy=true
- **AND** sorted_at is set to the creation time

#### Scenario: Successful creation with sourceUrl
- **WHEN** a valid request includes a `sourceUrl` field
- **THEN** the API returns 201 with the created item
- **AND** the item has `sourceUrl` equal to the submitted value

#### Scenario: Duplicate name
- **WHEN** a request with a name that already exists is sent
- **THEN** the API returns 409 Conflict with an error message

#### Scenario: Missing name
- **WHEN** a request without a name is sent
- **THEN** the API returns 400 Bad Request with an error message

#### Scenario: Missing category
- **WHEN** a request without a category is sent
- **THEN** the API returns 400 Bad Request with an error message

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

### Requirement: Delete stock item
The system SHALL delete a stock item via `DELETE /api/stock-items/:id`. The check that the item is not in the shopping list and the deletion SHALL happen in one SQL statement, so that a concurrent request cannot change `want_to_buy` between them. A delete SHALL NOT return 500 only because another request changed or deleted the item concurrently.

#### Scenario: Successful deletion
- **WHEN** a delete request is sent for an existing item with wantToBuy=false
- **THEN** the API returns 204 No Content
- **AND** the item is removed from the database

#### Scenario: Cannot delete item in shopping list
- **WHEN** a delete request is sent for an item with wantToBuy=true
- **THEN** the API returns 409 Conflict with an error message

#### Scenario: Item not found
- **WHEN** a delete request is sent for a non-existent item ID
- **THEN** the API returns 404 Not Found

#### Scenario: Item marked want to buy after the request started
- **WHEN** another request sets wantToBuy=true on the item and commits before the delete statement runs
- **THEN** the item is not deleted
- **AND** the API returns 409 Conflict

#### Scenario: Concurrent deletes of the same item
- **WHEN** two delete requests for the same item with wantToBuy=false run concurrently
- **THEN** one returns 204 No Content and the other returns 404 Not Found
- **AND** neither returns 500

#### Scenario: Item changed between the delete and the re-read
- **WHEN** the delete statement removes no row and, before the re-read, another request sets wantToBuy=false on the item
- **THEN** the item is not deleted and the API returns 409 Conflict (not 500)

### Requirement: JSON response format
The system SHALL return JSON responses with camelCase keys, including `sourceUrl`.

#### Scenario: Response key format
- **WHEN** any stock item is returned in a response
- **THEN** keys use camelCase (e.g., wantToBuy, imageUrl, sourceUrl, createdAt, updatedAt, sortedAt)
- **AND** `sourceUrl` is `null` when no URL is associated with the item

### Requirement: ItemCard source URL link
The system SHALL display an external link icon in `ItemCard` when the item has a non-null `sourceUrl`, allowing navigation to the original product page.

#### Scenario: Link icon shown when sourceUrl exists
- **WHEN** a stock item has a non-null `sourceUrl`
- **THEN** `ItemCard` renders an `MdOpenInNew` icon button in the action button row
- **AND** clicking the icon opens `sourceUrl` in a new browser tab with `rel="noopener noreferrer"`

#### Scenario: Link icon hidden when sourceUrl is null
- **WHEN** a stock item has `sourceUrl=null`
- **THEN** `ItemCard` does NOT render the external link icon

### Requirement: Extract product info from URL endpoint
The system SHALL provide `POST /api/extract-from-url` as an extension to the stock items API surface.

#### Scenario: Route is registered
- **WHEN** the backend starts
- **THEN** `POST /api/extract-from-url` is registered and returns a non-404 response for valid requests
