## 1. fetch のラッパー

- [x] 1.1 proposal の「ユーザーシナリオとテスト設計」のうち、ラッパー単体のケース（Auth の 429 → 503、Auth 以外の 429 はそのまま、429 以外はそのまま、string・URL・Request の URL、末尾の `/` の有無、warn の内容にトークンや本文が出ない、例外はそのまま投げる）をテストに書き、実装前に落ちることを確かめる
- [x] 1.2 `frontend/src/lib/` にラッパーを実装し、1.1 のテストが通ることを確かめる
- [x] 1.3 design D4（429 の後に更新の要求を送らない期限）を、proposal の S-8 のテストを先に書いて落ちることを確かめてから実装し、通ることを確かめる
- [x] 1.4 design D5 のうちラッパー側（`AbortSignal` の中断後は Auth に要求を出さず 503、送信中の要求に signal を渡す）を、proposal の S-9 (a) のテストを先に書いてから実装し、通ることを確かめる
- [x] 1.5 実際の auth-js を使ったテストで、ラッパーを通した 429 が `refreshSession()` で `isAuthRetryableFetchError` になり、セッションを消さないこと、ラッパーなしでは消すことを確かめる（auth-js の版を上げて挙動が変わったら落ちるテスト）

## 2. クライアントへの組み込み

- [x] 2.1 `supabaseClient.ts` の `createBrowserClient` と `supabaseServerClient.ts` の `createServerClient` に `global: { fetch }` でラッパーを渡す。渡していることを単体テストで確かめ、既存の `supabaseClient`・`supabaseServerClient`・`middleware`・`sessionOutcome` のテストが通ることを確かめる
- [x] 2.2 `createSupabaseServerClient` に省略可能な `AbortSignal` を足し、middleware の `getClaims()` を 5 秒で打ち切って判定不能にし、打ち切り時に中断する（design D5）。proposal の S-9 (b) のテストを先に書いて落ちることを確かめてから実装し、通ることを確かめる。`/auth/callback` は signal を渡さず挙動が変わらないことを既存のテストで確かめる
- [x] 2.3 proposal のシナリオのうち、middleware（期限切れのトークンの更新に 429、JWKS の取得に 429 → リダイレクトしない・cookie を消さない、本当の拒否は従来どおり）と `refreshAccessToken()`（429 → `offline`）のテストを書き、通ることを確かめる

## 3. TLA+ モデル

- [ ] 3.1 `AuthSession.tla` に `RateLimitRetryable` を足し、design D3 のとおり `Current`（429 を含めて pass）と `Incident393`（旧 `CurrentRateLimit`、fail）を作る。ほかの cfg に定数を足し、`expect.tsv` を更新して `tools/tla/check.sh tools/auth-session` が終了コード 0 か 2 で終わることを確かめる
- [ ] 3.2 `covered.tsv` に `supabaseServerClient.ts` とラッパーのファイルを足し、`.github/workflows/formal.yml` の paths に足す。`--rehash` のあと `tools/tla/check.sh tools/auth-session` が 0、`tools/tla/test.sh` が通ることを確かめる
- [ ] 3.3 README の設定の表、action と実装の対応、auth-js の挙動の表（429 はラッパーが 503 に読み替える）を直す

## 4. 検証

- [ ] 4.1 ラッパーを外す・読み替えを 429 以外の状態にするなど、実装を一時的に壊してテストが落ちることを確かめる（戻す）。結果をこのファイルに表で残す
- [ ] 4.2 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（frontend・backend・e2e・Formal）が通ることを確認する
