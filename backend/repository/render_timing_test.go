package repository

import (
	"context"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/stretchr/testify/assert"
	"github.com/stretchr/testify/require"
)

func TestRenderTimingInsert(t *testing.T) {
	ctx := context.Background()
	_, err := testPool.Exec(ctx, "TRUNCATE render_timings")
	require.NoError(t, err)

	repo := NewPgRenderTimingRepository(testPool)
	err = repo.Insert(ctx, RenderTiming{
		FCPMs: 812, ResponseStartMs: 120, ResponseEndMs: 301,
		DeviceClass: "mobile", IsStandalone: true, SWControlled: false,
	})
	require.NoError(t, err)

	var (
		fcp, start, end int
		device          string
		standalone, sw  bool
	)
	err = testPool.QueryRow(ctx,
		`SELECT fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled
		 FROM render_timings`).Scan(&fcp, &start, &end, &device, &standalone, &sw)
	require.NoError(t, err)
	assert.Equal(t, []any{812, 120, 301, "mobile", true, false},
		[]any{fcp, start, end, device, standalone, sw})
}

func TestRenderTimingInsert_DBRejectsOutOfRange(t *testing.T) {
	repo := NewPgRenderTimingRepository(testPool)
	err := repo.Insert(context.Background(), RenderTiming{
		FCPMs: 120001, ResponseStartMs: 1, ResponseEndMs: 1, DeviceClass: "desktop",
	})
	assert.Error(t, err, "CHECK 制約が最後の砦になる")
}

func TestRenderTimingsHasNoIdentifyingColumns(t *testing.T) {
	rows, err := testPool.Query(context.Background(),
		`SELECT column_name FROM information_schema.columns WHERE table_name = 'render_timings'`)
	require.NoError(t, err)
	defer rows.Close()
	var cols []string
	for rows.Next() {
		var c string
		require.NoError(t, rows.Scan(&c))
		cols = append(cols, c)
	}
	assert.ElementsMatch(t, []string{
		"id", "created_at", "fcp_ms", "response_start_ms", "response_end_ms",
		"device_class", "is_standalone", "sw_controlled",
	}, cols, "個人を特定できる列を足すときはこのテストと spec を見直すこと")
}

// Supabase では anon / authenticated に public スキーマのテーブル権限が自動で付く（TestMain で再現）。
// 013 で書き込みの権限は取り消したが、権限が戻っても RLS（ポリシーなし）が書き込みと読み取りを
// 止めることを確認する。GRANT はトランザクションの中で行い、ロールバックで元に戻す
// （テーブル全体に GRANT すると 013 の取り消しを打ち消し、他のテストの結果が順序に依存する）。
func TestRenderTimingsRLSBlocksPublicRoles(t *testing.T) {
	ctx := context.Background()
	for _, role := range []string{"anon", "authenticated"} {
		t.Run(role, func(t *testing.T) {
			// 他テストへ GRANT と SET ROLE が漏れないよう、専用のトランザクションで行う。
			tx, err := testPool.Begin(ctx)
			require.NoError(t, err)
			defer func() { _ = tx.Rollback(ctx) }()
			_, err = tx.Exec(ctx, "GRANT INSERT ON render_timings TO "+role)
			require.NoError(t, err)
			_, err = tx.Exec(ctx, "SET LOCAL ROLE "+role)
			require.NoError(t, err)

			_, err = tx.Exec(ctx,
				`INSERT INTO render_timings (fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled)
				 VALUES (1, 1, 1, 'mobile', false, false)`)
			var pgErr *pgconn.PgError
			require.ErrorAs(t, err, &pgErr)
			assert.Equal(t, `new row violates row-level security policy for table "render_timings"`, pgErr.Message,
				"権限があっても INSERT は RLS で拒否される")
		})
	}

	t.Run("select returns no rows for anon even when a row exists", func(t *testing.T) {
		_, err := testPool.Exec(ctx, `INSERT INTO render_timings (fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled)
			VALUES (1, 1, 1, 'mobile', false, false)`)
		require.NoError(t, err)
		tx, err := testPool.Begin(ctx)
		require.NoError(t, err)
		defer func() { _ = tx.Rollback(ctx) }()
		_, err = tx.Exec(ctx, "SET LOCAL ROLE anon")
		require.NoError(t, err)
		var n int
		require.NoError(t, tx.QueryRow(ctx, "SELECT count(*) FROM render_timings").Scan(&n))
		assert.Zero(t, n)
	})
}
