## Context

- `/stock-items` は SSR で在庫を初期 HTML に埋め込む（`stock-items-ssr-prefetch`）。在庫は初回 HTML に含まれるので、「在庫が見えた」のは最初の描画（FCP）とほぼ同時になる。
- 主な対象は iPhone PWA（Safari）。LCP と Element Timing は無いが、Paint Timing（`first-contentful-paint`）と Navigation Timing はある。
- Go API は Echo。`jwtOnlyMW`（認証のみ、グループ不要）と `jwtGroupMW` がある（`backend/main.go`）。
- DB のマイグレーションは Supabase SQL Editor で手動適用（`docs/operations.md`）。
- 動機は proposal.md を参照。

## Goals / Non-Goals

**Goals:**
- Safari を含む実機で取れる指標で、アクセスから最初の描画までを集める。
- 保存期間を自分で決められ、SQL で p50・p75 が出せる。

**Non-Goals:**
- LCP・INP・CLS の収集（Speed Insights が担う）。
- `/stock-items` 以外のルートの計測。
- ダッシュボードの実装。
- クライアント遷移（SPA 内の移動）の計測。

## Decisions

**D1. 終点は `first-contentful-paint`。** 候補は「在庫カードが描画された時刻を `requestAnimationFrame` で測る」だが、これはハイドレーション後になり、実際より遅い値になる。SSR で在庫が初期 HTML に入っているので、FCP が最も近く、Safari でも取れる。FCP は在庫以外（ヘッダー等）の描画も拾うので「在庫が見えた瞬間」とのずれは残る。このずれは Risks に記す。

**D2. 起点は `performance.timeOrigin`。** 3 値はすべて `timeOrigin` からのミリ秒で送る。`responseStart` と `responseEnd` を併送するのは、FCP の遅れがサーバー応答（TTFB）側かクライアント側かを後で切り分けるため。

**D3. 送信先は Go API の `POST /api/render-timings`、認証は `jwtOnlyMW`。** 直接 Supabase に insert する案は、RLS のポリシーを匿名性と両立させる設計が要り、検証も DB 側に寄る。Go API なら範囲検証をコードとテストで持てる。未認証を 401 にすれば、不特定多数による書き込みを防げる。保存するのはユーザーと結びつかない値だけにする。

**D4. 送信は `navigator.sendBeacon`、なければ `fetch(..., {keepalive: true})`。** sendBeacon は `Authorization` ヘッダーを付けられない。そのため `fetch` の `keepalive: true` を主にし、sendBeacon は使わない。Bearer トークンは既存の `lib/api.ts` の仕組みで付ける。

**D5. 1 ページロード 1 回。** 送信後はフラグを立てる。ドキュメントの最初の URL（Navigation Timing の `name`）のパスが `/stock-items` でなければ送らない。FCP 前にページが隠れたら（`visibilitychange`）送らない。

**D6. デバイス区分は `(pointer: coarse)` で判定する。** coarse なら `mobile`、それ以外は `desktop`。幅で判定する案は、デスクトップのウィンドウを狭めただけで mobile になる。UA 文字列は保存しない方針に合わない。PWA は `(display-mode: standalone)` または `navigator.standalone`、Service Worker は `navigator.serviceWorker.controller` の有無で判定する。

**D7. テーブルは `render_timings`。** 列は `id`、`created_at`、`fcp_ms`、`response_start_ms`、`response_end_ms`、`device_class`、`is_standalone`、`sw_controlled`。値は整数ミリ秒（四捨五入）。RLS を有効にしてポリシーを作らず、公開 API から遮断する。Go API の接続ロールは RLS をバイパスする想定だが、実装時に確認する。

**D8. 集計は `docs/operations.md` に SQL を載せる。** `percentile_cont(0.5/0.75) WITHIN GROUP`、期間、デバイス別、PWA 別。ビューは作らない。

## Risks / Trade-offs

- [FCP は在庫以外の描画も拾い、在庫表示より早く出うる] → FCP と `responseEnd` の差も保存するので、基準値としては「FCP」を使い、10倍速化の前後で同じ定義のまま比較する。絶対値ではなく前後比が目的。
- [本番の DB マイグレーションが手動] → マージ前に SQL Editor で適用する手順を PR に書く。未適用のまま API が動くと insert が失敗し 500 になるが、フロントは失敗を無視するので画面には影響しない。
- [書き込みの乱用] → 認証必須、値の範囲検証、本文サイズ上限（1 KiB）、クライアントは 1 ページロード 1 回（再マウントでも再送しない）。認証済みのユーザーがトークンで繰り返し POST すれば、件数の水増しや値の偽装はできる。家庭用アプリで許容し、レート制限や古い行の削除は入れない。乱用が見えたら追加する。
- [Lambda の負荷] → 1 ページロードごとに 1 リクエスト増える。小さな insert で、画面表示後に送るので体感には影響しない。
- [データが増え続ける] → 1 行が小さく、現在の利用規模では当面問題ない。保持期間の自動削除は入れず、必要になったら手動で削除する。

## Migration Plan

1. PR をマージする前に、`012_create_render_timings.sql` を Supabase SQL Editor で本番に適用する（ユーザー作業）。
2. マージして、フロントとバックエンドを通常どおりデプロイする。
3. 本番で `/stock-items` を開き、SQL で行が入ったことを確認する。
4. ロールバックは、フロントの送信を止めるコミットを revert する。テーブルは残してよい。
