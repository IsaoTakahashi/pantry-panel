## MODIFIED Requirements

### Requirement: Service Worker のランタイムキャッシュ戦略
SW は以下のランタイムキャッシュ戦略を MUST 適用する:
- API (`/api/*`、Lambda Function URL 宛て): **NetworkOnly**（キャッシュしない）
- 静的アセット（`/_next/static/*`, `/icon-*.png`, `/favicon.ico`, `/manifest.webmanifest`）: **CacheFirst**
- `/stock-items` の HTML（`document` destination）: **StaleWhileRevalidate**。キャッシュがあれば即座にそれを返し、同時にネットワークから取得する。取得した応答が在庫一覧の描画された正常な応答のときだけキャッシュを更新する MUST。キャッシュがなければネットワークの応答を返す MUST。
- `/stock-items` 以外の shell HTML（`document` destination）: **NetworkFirst**。オンライン時は常に最新の HTML を取得し、取得成功時はキャッシュを更新する。ネットワーク失敗時のみキャッシュ済 HTML にフォールバックする MUST。

#### Scenario: API レスポンスはキャッシュされない
- **WHEN** SW が `/api/stock-items` のレスポンスを受け取る
- **THEN** CacheStorage に保存されない

#### Scenario: 静的アセットはキャッシュ優先で返る
- **WHEN** キャッシュ済の `_next/static/chunks/*` を再リクエストする
- **THEN** ネットワーク非依存でキャッシュから返る

#### Scenario: /stock-items の HTML はキャッシュから即座に返り、裏で更新される
- **WHEN** オンラインでキャッシュ済の `/stock-items` HTML を再リクエストする
- **THEN** キャッシュ済 HTML が即座に返り、裏でネットワークから取得した正常な応答で次回向けにキャッシュが更新される

#### Scenario: /stock-items の異常な応答でキャッシュは更新されない
- **WHEN** 裏で取得した `/stock-items` の応答が転送・エラー・初期在庫なしの描画である
- **THEN** キャッシュ済 HTML は更新されない

#### Scenario: /stock-items はオフライン時もキャッシュから返る
- **WHEN** オフラインでキャッシュ済の `/stock-items` HTML をリクエストする
- **THEN** キャッシュ済 HTML が返る

#### Scenario: shell HTML はオンライン時に最新を取得する
- **WHEN** オンラインでキャッシュ済の `/stock-items` 以外の HTML を再リクエストする
- **THEN** ネットワークから最新 HTML が返り、その内容で次回向けにキャッシュが更新される

#### Scenario: shell HTML はオフライン時にキャッシュへフォールバックする
- **WHEN** オフラインで `/stock-items` 以外の HTML をリクエストし、ネットワーク取得が失敗する
- **THEN** キャッシュ済 HTML が返る
