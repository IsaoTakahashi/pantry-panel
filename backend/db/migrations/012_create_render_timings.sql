-- 実ユーザーの /stock-items 初回表示時間（Issue #363）。
-- ユーザー・グループ・IP・UA・URL は保存しない（匿名の分布だけを集める）。
-- RLS を有効にしてポリシーを作らないため、Supabase の公開 API（anon / authenticated）
-- からは読み書きできない。書き込みは Go API の接続ロール（RLS をバイパス）だけが行う。
CREATE TABLE render_timings (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  fcp_ms            INTEGER NOT NULL CHECK (fcp_ms > 0 AND fcp_ms <= 120000),
  response_start_ms INTEGER NOT NULL CHECK (response_start_ms > 0 AND response_start_ms <= 120000),
  response_end_ms   INTEGER NOT NULL CHECK (response_end_ms > 0 AND response_end_ms <= 120000),
  device_class      TEXT NOT NULL CHECK (device_class IN ('mobile', 'desktop')),
  is_standalone     BOOLEAN NOT NULL,
  sw_controlled     BOOLEAN NOT NULL
);

CREATE INDEX render_timings_created_at_idx ON render_timings (created_at);

ALTER TABLE render_timings ENABLE ROW LEVEL SECURITY;
