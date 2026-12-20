package repository

import (
	"context"

	"github.com/jackc/pgx/v5/pgxpool"
)

type PgRenderTimingRepository struct {
	pool *pgxpool.Pool
}

func NewPgRenderTimingRepository(pool *pgxpool.Pool) *PgRenderTimingRepository {
	return &PgRenderTimingRepository{pool: pool}
}

func (r *PgRenderTimingRepository) Insert(ctx context.Context, t RenderTiming) error {
	_, err := r.pool.Exec(ctx,
		`INSERT INTO render_timings
		   (fcp_ms, response_start_ms, response_end_ms, device_class, is_standalone, sw_controlled)
		 VALUES ($1, $2, $3, $4, $5, $6)`,
		t.FCPMs, t.ResponseStartMs, t.ResponseEndMs, t.DeviceClass, t.IsStandalone, t.SWControlled)
	return err
}
