package repository

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

// Supabase の公開 API ロールと、public の新しいテーブルに付く既定の権限を再現する。
// TestMain でマイグレーションより前に流す。
const supabaseRolesSQL = `
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'anon') THEN
    CREATE ROLE anon NOLOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'authenticated') THEN
    CREATE ROLE authenticated NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON TABLES TO anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT ALL ON SEQUENCES TO anon, authenticated;
`

// Supabase の auth.uid() の代わり。JWT の sub の代わりに request.jwt.claim.sub を読む。
const supabaseAuthUIDSQL = `
CREATE SCHEMA auth;
GRANT USAGE ON SCHEMA auth TO anon, authenticated;
CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $$
  SELECT nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
$$;
`

var apiRoles = []string{"anon", "authenticated"}

type apiAccessFixture struct {
	groupID uuid.UUID
	userID  uuid.UUID
	token   uuid.UUID
	itemID  uuid.UUID
}

func setupAPIAccessFixture(t *testing.T) apiAccessFixture {
	t.Helper()
	ctx := context.Background()
	pool, groupID := setupTestDB(t)
	f := apiAccessFixture{groupID: groupID, userID: uuid.New()}
	_, err := pool.Exec(ctx, "TRUNCATE render_timings")
	require.NoError(t, err)
	_, err = pool.Exec(ctx,
		`INSERT INTO render_timings (fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled)
		 VALUES (1, 1, 1, 'mobile', false, false)`)
	require.NoError(t, err)
	_, err = pool.Exec(ctx,
		"INSERT INTO group_members (group_id, user_id, role) VALUES ($1, $2, 'owner')", f.groupID, f.userID)
	require.NoError(t, err)
	require.NoError(t, pool.QueryRow(ctx,
		"INSERT INTO invitations (group_id, created_by, expires_at) VALUES ($1, $2, now() + interval '1 day') RETURNING token",
		f.groupID, f.userID).Scan(&f.token))
	require.NoError(t, pool.QueryRow(ctx,
		"INSERT INTO stock_items (group_id, name, category) VALUES ($1, '醤油', '調味料') RETURNING id",
		f.groupID).Scan(&f.itemID))
	return f
}

// asRole は専用のトランザクションで SET LOCAL ROLE し、fn を流してからロールバックする。
// ロールが他のテストへ漏れない。sub を渡すと auth.uid() がその値を返す。
func asRole(t *testing.T, role string, sub *uuid.UUID, fn func(tx pgx.Tx) error) error {
	t.Helper()
	ctx := context.Background()
	tx, err := testPool.Begin(ctx)
	require.NoError(t, err)
	defer func() { _ = tx.Rollback(ctx) }()
	_, err = tx.Exec(ctx, "SET LOCAL ROLE "+role)
	require.NoError(t, err)
	if sub != nil {
		_, err = tx.Exec(ctx, "SELECT set_config('request.jwt.claim.sub', $1, true)", sub.String())
		require.NoError(t, err)
	}
	return fn(tx)
}

// snapshotAppTables は 5 テーブルの中身を接続ロール（RLS を通らない）で文字列にする。
func snapshotAppTables(t *testing.T) map[string][]string {
	t.Helper()
	out := map[string][]string{}
	for _, tbl := range []string{"groups", "group_members", "invitations", "stock_items", "render_timings"} {
		rows, err := testPool.Query(context.Background(),
			"SELECT t::text FROM "+tbl+" t ORDER BY t::text")
		require.NoError(t, err)
		var vals []string
		for rows.Next() {
			var s string
			require.NoError(t, rows.Scan(&s))
			vals = append(vals, s)
		}
		rows.Close()
		require.NoError(t, rows.Err())
		out[tbl] = vals
	}
	return out
}

// RLS の違反（"new row violates row-level security policy"）も 42501 なので、
// メッセージで権限の取り消しによる拒否であることまで確かめる。
func assertPermissionDenied(t *testing.T, err error, table string) {
	t.Helper()
	var pgErr *pgconn.PgError
	if !assert.True(t, errors.As(err, &pgErr), "権限エラーになるはず: %v", err) {
		return
	}
	assert.Equal(t, "42501", pgErr.Code)
	assert.Equal(t, "permission denied for table "+table, pgErr.Message)
}

func TestAPIRolesCannotWriteAppTables(t *testing.T) {
	for _, role := range apiRoles {
		t.Run(role, func(t *testing.T) {
			f := setupAPIAccessFixture(t)
			before := snapshotAppTables(t)

			writes := []struct {
				name, table, sql string
				args             []any
			}{
				{"insert groups", "groups", "INSERT INTO groups (name) VALUES ('x')", nil},
				{"update groups", "groups", "UPDATE groups SET name = 'x' WHERE id = $1", []any{f.groupID}},
				{"delete groups", "groups", "DELETE FROM groups WHERE id = $1", []any{f.groupID}},
				{"truncate groups", "groups", "TRUNCATE groups CASCADE", nil},
				{"insert group_members", "group_members", "INSERT INTO group_members (group_id, user_id) VALUES ($1, $2)", []any{f.groupID, uuid.New()}},
				{"update group_members", "group_members", "UPDATE group_members SET role = 'member' WHERE group_id = $1", []any{f.groupID}},
				{"delete group_members", "group_members", "DELETE FROM group_members WHERE group_id = $1", []any{f.groupID}},
				{"truncate group_members", "group_members", "TRUNCATE group_members", nil},
				{"insert invitations", "invitations", "INSERT INTO invitations (group_id, created_by, expires_at) VALUES ($1, $2, now())", []any{f.groupID, f.userID}},
				{"update invitations", "invitations", "UPDATE invitations SET use_count = 99 WHERE token = $1", []any{f.token}},
				{"delete invitations", "invitations", "DELETE FROM invitations WHERE token = $1", []any{f.token}},
				{"truncate invitations", "invitations", "TRUNCATE invitations", nil},
				{"insert stock_items", "stock_items", "INSERT INTO stock_items (group_id, name, category) VALUES ($1, 'x', 'x')", []any{f.groupID}},
				{"update stock_items", "stock_items", "UPDATE stock_items SET name = 'x' WHERE id = $1", []any{f.itemID}},
				{"delete stock_items", "stock_items", "DELETE FROM stock_items WHERE id = $1", []any{f.itemID}},
				{"truncate stock_items", "stock_items", "TRUNCATE stock_items", nil},
				{"insert render_timings", "render_timings", "INSERT INTO render_timings (fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled) VALUES (1, 1, 1, 'mobile', false, false)", nil},
				{"update render_timings", "render_timings", "UPDATE render_timings SET fcp_ms = 2", nil},
				{"delete render_timings", "render_timings", "DELETE FROM render_timings", nil},
				{"truncate render_timings", "render_timings", "TRUNCATE render_timings", nil},
			}
			for _, w := range writes {
				t.Run(w.name, func(t *testing.T) {
					// authenticated は所属するユーザーとして試す（RLS の SELECT ポリシーに当たる状態）。
					err := asRole(t, role, &f.userID, func(tx pgx.Tx) error {
						_, err := tx.Exec(context.Background(), w.sql, w.args...)
						return err
					})
					assertPermissionDenied(t, err, w.table)
				})
			}

			assert.Equal(t, before, snapshotAppTables(t), "行は変わらない")
		})
	}
}

func TestAPIRolesCannotReadGroups(t *testing.T) {
	for _, role := range apiRoles {
		t.Run(role, func(t *testing.T) {
			f := setupAPIAccessFixture(t)
			var n int
			err := asRole(t, role, &f.userID, func(tx pgx.Tx) error {
				return tx.QueryRow(context.Background(), "SELECT count(*) FROM groups").Scan(&n)
			})
			require.NoError(t, err)
			assert.Zero(t, n, "所属するユーザーでも groups は 0 行")
		})
	}
}

// Realtime が使う SELECT は残っている: 所属するユーザーは自分のグループの在庫だけ読め、anon は読めない。
func TestStockItemsSelectForAPIRoles(t *testing.T) {
	f := setupAPIAccessFixture(t)
	ctx := context.Background()
	var otherGroupID uuid.UUID
	require.NoError(t, testPool.QueryRow(ctx,
		"INSERT INTO groups (name) VALUES ('他のグループ') RETURNING id").Scan(&otherGroupID))
	_, err := testPool.Exec(ctx,
		"INSERT INTO stock_items (group_id, name, category) VALUES ($1, '味噌', '調味料')", otherGroupID)
	require.NoError(t, err)

	t.Run("authenticated sees only own group's rows", func(t *testing.T) {
		var ids []uuid.UUID
		err := asRole(t, "authenticated", &f.userID, func(tx pgx.Tx) error {
			rows, err := tx.Query(ctx, "SELECT id FROM stock_items")
			if err != nil {
				return err
			}
			ids, err = pgx.CollectRows(rows, pgx.RowTo[uuid.UUID])
			return err
		})
		require.NoError(t, err)
		assert.Equal(t, []uuid.UUID{f.itemID}, ids)
	})

	t.Run("anon sees no rows", func(t *testing.T) {
		var n int
		err := asRole(t, "anon", nil, func(tx pgx.Tx) error {
			return tx.QueryRow(ctx, "SELECT count(*) FROM stock_items").Scan(&n)
		})
		require.NoError(t, err)
		assert.Zero(t, n)
	})
}

func TestAllPublicTablesHaveRLS(t *testing.T) {
	rows, err := testPool.Query(context.Background(),
		`SELECT c.relname FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') AND NOT c.relrowsecurity
		 ORDER BY c.relname`)
	require.NoError(t, err)
	withoutRLS, err := pgx.CollectRows(rows, pgx.RowTo[string])
	require.NoError(t, err)
	assert.Empty(t, withoutRLS, "RLS が無効のテーブル")

	var total int
	require.NoError(t, testPool.QueryRow(context.Background(),
		`SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
		 WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p')`).Scan(&total))
	assert.GreaterOrEqual(t, total, 5, "マイグレーションで作ったテーブルを数えている")
}
