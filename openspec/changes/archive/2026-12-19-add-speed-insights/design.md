## Context

Issue #360（在庫表示の 10 倍化）の前提として、実ユーザーの表示時間を記録したい。Vercel の Hobby プランで使える Speed Insights を使う。フロントエンドは Next.js 16（App Router、`cacheComponents: true`）で、ルート layout は `instant = false` でブロックする構成である。Service Worker は Serwist で、`/api/*` を NetworkOnly、静的アセットを CacheFirst、ドキュメントを NetworkFirst で扱う。

## Goals / Non-Goals

**Goals:**
- 本番の実ユーザーの Web Vitals を `/stock-items` などのルートごとに記録する
- 在庫の初期表示（JS 無効でも見える SSR の HTML）を一切遅くしない

**Non-Goals:**
- 「在庫が表示されるまで」を直接測る独自指標（カスタムイベント）の送信。まず標準の LCP・FCP で傾向を見る。足りなければ #360 で検討する
- Web Analytics（ページビュー）の導入

## Decisions

- **`@vercel/speed-insights/next` の `<SpeedInsights />` をルート layout の `<body>` 末尾に置く。** Next.js 用のコンポーネントは、ルート（`/stock-items` のような動的パラメータを除いたパス）単位で集計してくれる。代わりに `@vercel/speed-insights` の `injectSpeedInsights()` を自前で呼ぶ案は、ルート名の付与を自分で書くことになるので採らない
- **サンプリングは既定（100%）のままにする。** 家庭用でアクセス数が少なく、間引くと分布が取れない

## Risks / Trade-offs

- [Cache Components の検証で `<SpeedInsights />` 内のルーティング hook がエラーになる] → ルート layout は `instant = false` なので本番の挙動は変わらない想定。`next build` と dev の両方で確認する
- [Speed Insights の無料枠を超える] → 家庭用のトラフィックでは超えない想定。超えた場合は Vercel 側で記録が止まるだけで、アプリの動作には影響しない
- [Service Worker が計測リクエストを妨げる] → `/_vercel/*` はどのキャッシュ規則にも該当しない。本番で送信を確認する

## Migration Plan

1. PR をマージして本番にデプロイする
2. ユーザーが Vercel の管理画面で Speed Insights を有効にする（未有効だとスクリプトは送信しない）
3. 本番で `/stock-items` を開き、`/_vercel/speed-insights/vitals` への送信を確認する

戻すときは、PR を revert すればよい。
