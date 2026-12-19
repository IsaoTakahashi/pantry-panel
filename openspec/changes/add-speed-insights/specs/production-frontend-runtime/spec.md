## ADDED Requirements

### Requirement: 本番の実ユーザーの表示性能を記録する

Frontend は本番環境で、実ユーザーのページ表示の Web Vitals（LCP・FCP・TTFB・INP・CLS）を、ページ（ルート）ごとに Vercel Speed Insights に記録する SHALL。計測用のスクリプトは在庫一覧の初期 HTML の描画を妨げてはならない MUST NOT（ページの読み込み後に非同期で読み込む）。

#### Scenario: 在庫一覧の表示性能が記録される
- **WHEN** ログイン済みのユーザーが本番環境で `/stock-items` を開く
- **THEN** そのページ表示の Web Vitals が `/stock-items` のルートとして Vercel Speed Insights に送信される

#### Scenario: 計測用スクリプトが初期表示を妨げない
- **WHEN** `/stock-items` の初期 HTML が JavaScript 無効の状態で読み込まれる
- **THEN** 在庫一覧は今までどおり初期 HTML だけで表示される
