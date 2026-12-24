## MODIFIED Requirements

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
