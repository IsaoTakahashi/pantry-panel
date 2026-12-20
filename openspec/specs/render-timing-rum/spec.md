# render-timing-rum Specification

## Purpose
`/stock-items` の初回表示時間を実ユーザーから収集し、保存して集計できるようにする。Speed Insights の有料指標に頼らず、10倍速化の前後を比べる基準値を得るための仕様。

## Requirements

### Requirement: 初回表示時間の計測と送信
ブラウザで `/stock-items` を直接開いた（ドキュメントの最初の URL が `/stock-items` の）とき、システムは `first-contentful-paint` の時刻、`responseStart`、`responseEnd` を、`performance.timeOrigin` からのミリ秒として 1 ページロードにつき 1 回だけ送信しなければならない（SHALL）。

#### Scenario: 直接アクセスで 1 回送信する
- **WHEN** ログイン済みのユーザーが `/stock-items` を開き、`first-contentful-paint` が記録される
- **THEN** 3 つの値が 1 回だけ送信される

#### Scenario: クライアント遷移では送信しない
- **WHEN** ドキュメントの最初の URL が `/login` で、その後 `/stock-items` へ画面遷移する
- **THEN** 値は送信されない

#### Scenario: 描画前にページが隠れたら送信しない
- **WHEN** `first-contentful-paint` が記録される前にページが非表示になる
- **THEN** 値は送信されない

#### Scenario: 自動操作されたブラウザでは送信しない
- **WHEN** `navigator.webdriver` が true のブラウザ（CI の E2E など）で `/stock-items` を直接開く
- **THEN** 値は送信されない

#### Scenario: 送信の失敗は画面に影響しない
- **WHEN** 送信が失敗する
- **THEN** ユーザーにエラーは表示されず、在庫一覧の操作は妨げられない

### Requirement: 計測値の保存
システムは受信した計測値を `render_timings` テーブルに保存しなければならない（SHALL）。各行はミリ秒の 3 値、デバイス区分（`mobile` または `desktop`）、PWA（standalone）で開いたか、Service Worker が制御していたか、受信時刻を持つ。

#### Scenario: 正しい値を保存する
- **WHEN** 認証済みのリクエストが範囲内の値と有効なデバイス区分を送る
- **THEN** 1 行が保存され、成功のステータスが返る

### Requirement: 入力の検証
システムは、3 値のどれかが欠けている、または 0 以下か 120000 ms を超える場合、デバイス区分が不正な場合、リクエストを保存せず 400 で拒否しなければならない（SHALL）。

#### Scenario: 範囲外の値を拒否する
- **WHEN** `fcpMs` が 120001 のリクエストを受ける
- **THEN** 400 が返り、行は保存されない

#### Scenario: 不正なデバイス区分を拒否する
- **WHEN** デバイス区分が `tablet` のリクエストを受ける
- **THEN** 400 が返り、行は保存されない

### Requirement: 認証と匿名性
システムは有効なアクセストークンのないリクエストを 401 で拒否しなければならない（SHALL）。システムはユーザー ID、グループ ID、IP アドレス、User-Agent、URL を保存してはならない（SHALL NOT）。

#### Scenario: 未認証は拒否する
- **WHEN** トークンなしで送信する
- **THEN** 401 が返り、行は保存されない

#### Scenario: 個人を特定できる列がない
- **WHEN** `render_timings` のスキーマを確認する
- **THEN** ユーザー、グループ、IP、UA、URL を表す列は存在しない

### Requirement: 外部からの直接アクセスの遮断
`render_timings` は Supabase の公開 API（anon / authenticated ロール）から読み書きできてはならない（SHALL NOT）。

#### Scenario: 公開 API からは見えない
- **WHEN** anon キーで `render_timings` を読み書きしようとする
- **THEN** 拒否される

### Requirement: 集計できること
運用者は SQL で、デバイス区分・PWA か・Service Worker の有無ごとに、各値の p50・p75・件数を、期間を指定して出せなければならない（SHALL）。

#### Scenario: デバイス別の p75 を出せる
- **WHEN** 運用者が `docs/operations.md` のクエリを実行する
- **THEN** デバイス区分ごとの p50・p75・件数が返る
