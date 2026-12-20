package repository

import "context"

// RenderTiming は 1 回のページロードで計測した /stock-items の初回表示時間。
// 値はすべて performance.timeOrigin からの整数ミリ秒。個人を特定できる項目は持たない。
type RenderTiming struct {
	FCPMs           int
	ResponseStartMs int
	ResponseEndMs   int
	DeviceClass     string // "mobile" | "desktop"
	IsStandalone    bool
	SWControlled    bool
}

type RenderTimingRepository interface {
	// Insert は計測値を 1 行保存する。
	Insert(ctx context.Context, t RenderTiming) error
}
