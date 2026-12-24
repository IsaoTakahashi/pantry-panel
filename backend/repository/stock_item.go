package repository

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"
)

type StockItem struct {
	ID        uuid.UUID `json:"id" db:"id"`
	Name      string    `json:"name" db:"name"`
	Category  string    `json:"category" db:"category"`
	ImageURL  *string   `json:"imageUrl" db:"image_url"`
	SourceURL *string   `json:"sourceUrl" db:"source_url"`
	WantToBuy bool      `json:"wantToBuy" db:"want_to_buy"`
	GroupID   uuid.UUID `json:"groupId" db:"group_id"`
	CreatedAt time.Time `json:"createdAt" db:"created_at"`
	UpdatedAt time.Time `json:"updatedAt" db:"updated_at"`
	SortedAt  time.Time `json:"sortedAt" db:"sorted_at"`
}

type StockItemRepository interface {
	List(ctx context.Context, groupID uuid.UUID) ([]StockItem, error)
	Get(ctx context.Context, id uuid.UUID, groupID uuid.UUID) (*StockItem, error)
	Create(ctx context.Context, groupID uuid.UUID, name, category string, wantToBuy *bool, sourceURL *string) (*StockItem, error)
	Update(ctx context.Context, id uuid.UUID, groupID uuid.UUID, params UpdateParams) (*StockItem, error)
	// DeleteUnlessWantToBuy returns pgx.ErrNoRows if the item does not exist
	// and ErrWantToBuy if it was not deleted because it is marked want to buy.
	DeleteUnlessWantToBuy(ctx context.Context, id uuid.UUID, groupID uuid.UUID) error
}

// ErrWantToBuy is returned by DeleteUnlessWantToBuy when the item is kept
// because it is marked want to buy.
var ErrWantToBuy = errors.New("stock item is marked as want to buy")

type UpdateParams struct {
	Name      *string
	Category  *string
	WantToBuy *bool
	ImageURL  *ImageURLUpdate
	SourceURL *SourceURLUpdate
}

type ImageURLUpdate struct {
	Value *string
}

type SourceURLUpdate struct {
	Value *string
}
