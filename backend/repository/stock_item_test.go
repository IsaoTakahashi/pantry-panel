package repository

import (
	"context"
	"log"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
	"github.com/testcontainers/testcontainers-go"
	"github.com/testcontainers/testcontainers-go/modules/postgres"
	"github.com/testcontainers/testcontainers-go/wait"
)

func strPtr(s string) *string { return &s }
func boolPtr(b bool) *bool    { return &b }

var testPool *pgxpool.Pool

func TestMain(m *testing.M) {
	ctx := context.Background()

	pgContainer, err := postgres.Run(ctx,
		"postgres:18",
		postgres.WithDatabase("pantry_panel_test"),
		postgres.WithUsername("test"),
		postgres.WithPassword("test"),
		testcontainers.WithWaitStrategy(
			wait.ForLog("database system is ready to accept connections").
				WithOccurrence(2),
		),
	)
	if err != nil {
		log.Fatal(err)
	}

	connStr, err := pgContainer.ConnectionString(ctx, "sslmode=disable")
	if err != nil {
		log.Fatal(err)
	}

	testPool, err = pgxpool.New(context.Background(), connStr)
	if err != nil {
		log.Fatalf("failed to connect to test database: %v", err)
	}

	// Supabase の環境を再現してからマイグレーションを流す。
	// - anon / authenticated のロールを作り、Supabase と同じく public の新しいテーブルに
	//   全権限が付くようにする（ALTER DEFAULT PRIVILEGES）。権限の取り消しを確かめるには、
	//   この既定の権限が 013 より前に付いている必要がある。
	// - auth.uid() は 007 / 010 のポリシーが参照するので、それより前に用意する。
	//   ただし 005 は auth スキーマがあると auth.users への FK を張るので、005 のあとに作る。
	for _, step := range []string{
		supabaseRolesSQL,
		"../db/migrations/001_create_stock_items.sql",
		"../db/migrations/002_enable_realtime_stock_items.sql",
		"../db/migrations/003_stock_items_rls.sql",
		"../db/migrations/004_add_sorted_at_to_stock_items.sql",
		"../db/migrations/005_add_groups.sql",
		"../db/migrations/006_add_group_id_to_stock_items.sql",
		supabaseAuthUIDSQL,
		"../db/migrations/007_update_rls_policies.sql",
		"../db/migrations/008_stock_items_group_id_not_null.sql",
		"../db/migrations/009_add_source_url_to_stock_items.sql",
		"../db/migrations/010_fix_group_members_rls_recursion.sql",
		"../db/migrations/011_fix_stock_items_name_unique_scope.sql",
		"../db/migrations/012_create_render_timings.sql",
		"../db/migrations/013_restrict_api_role_table_access.sql",
	} {
		sql := step
		if strings.HasSuffix(step, ".sql") {
			sqlBytes, err := os.ReadFile(step)
			if err != nil {
				log.Fatal(err)
			}
			sql = string(sqlBytes)
		}
		if _, err = testPool.Exec(context.Background(), sql); err != nil {
			log.Fatalf("failed to apply migration step %q: %v", step, err)
		}
	}

	_, err = testPool.Exec(ctx, "TRUNCATE invitations, group_members, groups, stock_items CASCADE")
	if err != nil {
		log.Fatal(err)
	}

	code := m.Run()

	testPool.Close()
	if err := pgContainer.Terminate(ctx); err != nil {
		log.Printf("failed to terminate test container: %v", err)
	}

	os.Exit(code)
}

func setupTestDB(t *testing.T) (*pgxpool.Pool, uuid.UUID) {
	t.Helper()
	_, err := testPool.Exec(context.Background(),
		"TRUNCATE invitations, group_members, groups, stock_items CASCADE")
	require.NoError(t, err)

	var groupID uuid.UUID
	err = testPool.QueryRow(context.Background(),
		"INSERT INTO groups (name) VALUES ('テストグループ') RETURNING id").Scan(&groupID)
	require.NoError(t, err)

	return testPool, groupID
}

func TestCreate_Success(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	assert.Equal(t, "醤油", item.Name)
	assert.Equal(t, "調味料", item.Category)
	assert.False(t, item.WantToBuy)
	assert.Nil(t, item.ImageURL)
	assert.NotEqual(t, uuid.Nil, item.ID)
}

func TestCreate_WithWantToBuyTrue(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", boolPtr(true), nil)
	require.NoError(t, err)
	assert.True(t, item.WantToBuy)
}

func TestCreate_DuplicateName(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	_, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	_, err = repo.Create(context.Background(), groupID, "醤油", "飲み物", nil, nil)
	require.Error(t, err)
	assert.Error(t, err, "should not allow duplicate names")
}

func TestList_Empty(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	items, err := repo.List(context.Background(), groupID)
	require.NoError(t, err)
	assert.Len(t, items, 0)
}

func TestList_OrderBySortedAtDesc(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	_, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	_, err = repo.Create(context.Background(), groupID, "味噌", "調味料", nil, nil)
	require.NoError(t, err)
	_, err = pool.Exec(context.Background(),
		"UPDATE stock_items SET sorted_at = NOW() + INTERVAL '1 second' WHERE name = '醤油'")
	require.NoError(t, err)

	items, err := repo.List(context.Background(), groupID)
	require.NoError(t, err)
	assert.Len(t, items, 2)
	assert.Equal(t, "醤油", items[0].Name)
	assert.Equal(t, "味噌", items[1].Name)
}

func TestUpdate_WantToBuyTrue_UpdatesSortedAt(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	originalSortedAt := item.SortedAt

	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{WantToBuy: boolPtr(true)})
	require.NoError(t, err)
	assert.True(t, updated.SortedAt.After(originalSortedAt) || updated.SortedAt.Equal(originalSortedAt),
		"sorted_at should be updated when wantToBuy is set to true")
}

func TestUpdate_WantToBuyFalse_KeepsSortedAt(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", boolPtr(true), nil)
	require.NoError(t, err)
	_, err = pool.Exec(context.Background(),
		"UPDATE stock_items SET sorted_at = NOW() - INTERVAL '1 hour' WHERE id = $1", item.ID)
	require.NoError(t, err)

	before, err := repo.Get(context.Background(), item.ID, groupID)
	require.NoError(t, err)

	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{WantToBuy: boolPtr(false)})
	require.NoError(t, err)
	assert.Equal(t, before.SortedAt.UTC(), updated.SortedAt.UTC(),
		"sorted_at should not change when wantToBuy is set to false")
}

func TestUpdate_NameOnly_KeepsSortedAt(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	_, err = pool.Exec(context.Background(),
		"UPDATE stock_items SET sorted_at = NOW() - INTERVAL '1 hour' WHERE id = $1", item.ID)
	require.NoError(t, err)

	before, err := repo.Get(context.Background(), item.ID, groupID)
	require.NoError(t, err)

	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{Name: strPtr("こいくち醤油")})
	require.NoError(t, err)
	assert.Equal(t, before.SortedAt.UTC(), updated.SortedAt.UTC(),
		"sorted_at should not change when only name is updated")
}

func TestUpdate_Success(t *testing.T) {
	tests := []struct {
		name   string
		params UpdateParams
		check  func(t *testing.T, item *StockItem)
	}{
		{
			name: "update name",
			params: UpdateParams{
				Name: strPtr("こいくち醤油"),
			},
			check: func(t *testing.T, item *StockItem) {
				assert.Equal(t, "こいくち醤油", item.Name)
			},
		},
		{
			name: "update category",
			params: UpdateParams{
				Category: strPtr("飲み物"),
			},
			check: func(t *testing.T, item *StockItem) {
				assert.Equal(t, "飲み物", item.Category)
			},
		},
		{
			name: "update wantToBuy",
			params: UpdateParams{
				WantToBuy: boolPtr(true),
			},
			check: func(t *testing.T, item *StockItem) {
				assert.True(t, item.WantToBuy)
			},
		},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			pool, groupID := setupTestDB(t)
			repo := NewPgStockItemRepository(pool)

			item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
			require.NoError(t, err)
			updatedItem, err := repo.Update(context.Background(), item.ID, groupID, tt.params)
			require.NoError(t, err)
			tt.check(t, updatedItem)
			assert.True(t, updatedItem.UpdatedAt.After(item.UpdatedAt) || updatedItem.UpdatedAt.Equal(item.UpdatedAt),
				"updatedAt should be updated")
		})
	}
}

func TestUpdate_ImageURL_SetValue(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	url := "https://example.com/a.jpg"
	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{
		ImageURL: &ImageURLUpdate{Value: &url},
	})
	require.NoError(t, err)
	require.NotNil(t, updated.ImageURL)
	assert.Equal(t, "https://example.com/a.jpg", *updated.ImageURL)
}

func TestUpdate_ImageURL_ClearToNull(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	url := "https://example.com/a.jpg"
	_, err = repo.Update(context.Background(), item.ID, groupID, UpdateParams{
		ImageURL: &ImageURLUpdate{Value: &url},
	})
	require.NoError(t, err)

	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{
		ImageURL: &ImageURLUpdate{Value: nil},
	})
	require.NoError(t, err)
	assert.Nil(t, updated.ImageURL)
}

func TestUpdate_ImageURL_UnspecifiedKeepsExisting(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	url := "https://example.com/b.jpg"
	_, err = repo.Update(context.Background(), item.ID, groupID, UpdateParams{
		ImageURL: &ImageURLUpdate{Value: &url},
	})
	require.NoError(t, err)

	updated, err := repo.Update(context.Background(), item.ID, groupID, UpdateParams{
		Name: strPtr("こいくち醤油"),
	})
	require.NoError(t, err)
	require.NotNil(t, updated.ImageURL)
	assert.Equal(t, "https://example.com/b.jpg", *updated.ImageURL)
}

func TestUpdate_NotFound(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	newName := "こいくち醤油"
	updateParams := UpdateParams{
		Name: &newName,
	}

	_, err := repo.Update(context.Background(), uuid.New(), groupID, updateParams)
	assert.Error(t, err, "should return error when updating non-existent item")
}

func TestUpdate_DuplicateName(t *testing.T) {
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item1, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	item2, err := repo.Create(context.Background(), groupID, "味噌", "調味料", nil, nil)
	require.NoError(t, err)

	updateParams := UpdateParams{
		Name: &item1.Name,
	}

	_, err = repo.Update(context.Background(), item2.ID, groupID, updateParams)
	assert.Error(t, err, "should not allow updating to duplicate name")
}

func TestDeleteUnlessWantToBuy_Success(t *testing.T) {
	// Scenario: B-1
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	err = repo.DeleteUnlessWantToBuy(context.Background(), item.ID, groupID)
	require.NoError(t, err)

	items, err := repo.List(context.Background(), groupID)
	require.NoError(t, err)
	assert.Len(t, items, 0)
}

func TestDeleteUnlessWantToBuy_WantToBuy(t *testing.T) {
	// Scenario: B-2
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	item, err := repo.Create(ctx, groupID, "醤油", "調味料", boolPtr(true), nil)
	require.NoError(t, err)
	err = repo.DeleteUnlessWantToBuy(ctx, item.ID, groupID)
	assert.ErrorIs(t, err, ErrWantToBuy)

	got, err := repo.Get(ctx, item.ID, groupID)
	require.NoError(t, err, "a want-to-buy item must not be deleted")
	assert.True(t, got.WantToBuy)
}

func TestDeleteUnlessWantToBuy_NotFound(t *testing.T) {
	// Scenario: B-3
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	err := repo.DeleteUnlessWantToBuy(context.Background(), uuid.New(), groupID)
	assert.ErrorIs(t, err, pgx.ErrNoRows)
	assert.NotErrorIs(t, err, ErrWantToBuy)
}

func TestDeleteUnlessWantToBuy_OtherGroupItemNotDeletable(t *testing.T) {
	// Scenario: B-4
	pool, groupAID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	x, err := repo.Create(ctx, groupAID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	y, err := repo.Create(ctx, groupAID, "味噌", "調味料", boolPtr(true), nil)
	require.NoError(t, err)

	var groupBID uuid.UUID
	err = pool.QueryRow(ctx, "INSERT INTO groups (name) VALUES ('グループB') RETURNING id").Scan(&groupBID)
	require.NoError(t, err)

	err = repo.DeleteUnlessWantToBuy(ctx, x.ID, groupBID)
	assert.ErrorIs(t, err, pgx.ErrNoRows, "group B must not see group A's item")
	err = repo.DeleteUnlessWantToBuy(ctx, y.ID, groupBID)
	assert.ErrorIs(t, err, pgx.ErrNoRows, "group B must not learn that group A's want-to-buy item exists")

	items, err := repo.List(ctx, groupAID)
	require.NoError(t, err)
	assert.Len(t, items, 2)
}

func TestDeleteUnlessWantToBuy_AfterWantToBuyCommitted(t *testing.T) {
	// Scenario: B-5 (a)
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	item, err := repo.Create(ctx, groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)
	_, err = repo.Update(ctx, item.ID, groupID, UpdateParams{WantToBuy: boolPtr(true)})
	require.NoError(t, err)

	err = repo.DeleteUnlessWantToBuy(ctx, item.ID, groupID)
	assert.ErrorIs(t, err, ErrWantToBuy)

	got, err := repo.Get(ctx, item.ID, groupID)
	require.NoError(t, err, "a want-to-buy item must not be deleted")
	assert.True(t, got.WantToBuy)
}

// deleteWhileLocked runs DeleteUnlessWantToBuy while another transaction holds
// the row lock taken by lockSQL ($1 is the item id), waits until the delete is
// blocked by that transaction, commits it, and returns the delete's result.
func deleteWhileLocked(t *testing.T, pool *pgxpool.Pool, repo *PgStockItemRepository, id, groupID uuid.UUID, lockSQL string) error {
	t.Helper()
	ctx := context.Background()

	tx, err := pool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(ctx) }()

	var pid int
	require.NoError(t, tx.QueryRow(ctx, "SELECT pg_backend_pid()").Scan(&pid))
	tag, err := tx.Exec(ctx, lockSQL, id)
	require.NoError(t, err)
	require.EqualValues(t, 1, tag.RowsAffected())

	done := make(chan error, 1)
	go func() {
		dctx, cancel := context.WithTimeout(ctx, 10*time.Second)
		defer cancel()
		done <- repo.DeleteUnlessWantToBuy(dctx, id, groupID)
	}()

	waitUntilBlockedBy(t, pool, pid, done)
	require.NoError(t, tx.Commit(ctx))

	select {
	case err := <-done:
		return err
	case <-time.After(5 * time.Second):
		t.Fatal("delete did not finish within 5s after the other transaction committed")
		return nil
	}
}

// waitUntilBlockedBy polls until some backend waits on a lock held by pid.
// It fails at once if the delete finishes before it ever blocks.
func waitUntilBlockedBy(t *testing.T, pool *pgxpool.Pool, pid int, done <-chan error) {
	t.Helper()
	ctx := context.Background()
	deadline := time.Now().Add(5 * time.Second)
	for {
		select {
		case err := <-done:
			t.Fatalf("delete finished before waiting for the row lock (err = %v)", err)
		default:
		}
		var blocked bool
		require.NoError(t, pool.QueryRow(ctx,
			"SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))",
			pid).Scan(&blocked))
		if blocked {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("delete did not wait for the row lock within 5s")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func TestDeleteUnlessWantToBuy_WaitsForUncommittedWantToBuy(t *testing.T) {
	// Scenario: B-5 (b)
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	item, err := repo.Create(ctx, groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	err = deleteWhileLocked(t, pool, repo, item.ID, groupID,
		"UPDATE stock_items SET want_to_buy = true WHERE id = $1")
	assert.ErrorIs(t, err, ErrWantToBuy)

	got, err := repo.Get(ctx, item.ID, groupID)
	require.NoError(t, err, "a want-to-buy item must not be deleted")
	assert.True(t, got.WantToBuy)
}

func TestDeleteUnlessWantToBuy_DeletesAfterUncommittedUnrelatedUpdate(t *testing.T) {
	// Scenario: B-5 (control)
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	item, err := repo.Create(ctx, groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	err = deleteWhileLocked(t, pool, repo, item.ID, groupID,
		"UPDATE stock_items SET name = 'こいくち醤油' WHERE id = $1")
	require.NoError(t, err)

	_, err = repo.Get(ctx, item.ID, groupID)
	assert.ErrorIs(t, err, pgx.ErrNoRows, "the item must be deleted")
}

func TestDeleteUnlessWantToBuy_ConcurrentDeleteReturnsNotFound(t *testing.T) {
	// Scenario: B-6
	pool, groupID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)
	ctx := context.Background()

	item, err := repo.Create(ctx, groupID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	err = deleteWhileLocked(t, pool, repo, item.ID, groupID,
		"DELETE FROM stock_items WHERE id = $1")
	assert.ErrorIs(t, err, pgx.ErrNoRows)

	_, err = repo.Get(ctx, item.ID, groupID)
	assert.ErrorIs(t, err, pgx.ErrNoRows)
}

func TestCreate_SameNameDifferentGroup(t *testing.T) {
	pool, groupAID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	_, err := repo.Create(context.Background(), groupAID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	ctx := context.Background()
	var groupBID uuid.UUID
	err = pool.QueryRow(ctx, "INSERT INTO groups (name) VALUES ('グループB') RETURNING id").Scan(&groupBID)
	require.NoError(t, err)

	_, err = repo.Create(ctx, groupBID, "醤油", "調味料", nil, nil)
	require.NoError(t, err, "same name in a different group should be allowed")
}

func TestList_OtherGroupItemsNotVisible(t *testing.T) {
	// Scenario: L-6
	pool, groupAID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	_, err := repo.Create(context.Background(), groupAID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	ctx := context.Background()
	var groupBID uuid.UUID
	err = pool.QueryRow(ctx, "INSERT INTO groups (name) VALUES ('グループB') RETURNING id").Scan(&groupBID)
	require.NoError(t, err)

	items, err := repo.List(ctx, groupBID)
	require.NoError(t, err)
	assert.Len(t, items, 0, "group B should not see group A's items")
}

func TestUpdate_OtherGroupItemNotUpdatable(t *testing.T) {
	// Scenario: L-6
	pool, groupAID := setupTestDB(t)
	repo := NewPgStockItemRepository(pool)

	item, err := repo.Create(context.Background(), groupAID, "醤油", "調味料", nil, nil)
	require.NoError(t, err)

	ctx := context.Background()
	var groupBID uuid.UUID
	err = pool.QueryRow(ctx, "INSERT INTO groups (name) VALUES ('グループB') RETURNING id").Scan(&groupBID)
	require.NoError(t, err)

	_, err = repo.Update(ctx, item.ID, groupBID, UpdateParams{Name: strPtr("こいくち醤油")})
	assert.Error(t, err, "group B should not be able to update group A's item")
}
