## 1. 準備

- [x] 1.1 `node_modules/next/dist/docs/` の `redirects.md`（Header, Cookie, and Query Matching）と `file-conventions/proxy.md`（matcher、`unstable_doesMiddlewareMatch`）を読む（`frontend/AGENTS.md`）
- [x] 1.2 JWT の `exp`・`iat` を読む共有関数を `frontend/src/lib/` に作り、`getInitialStockItems.ts` の `readJwtExp` を置き換える（テスト先行）

## 2. `/stock-items` を middleware から外す（D1）

- [x] 2.1 matcher のテストを書く（`unstable_doesMiddlewareMatch`）: `/stock-items` は一致しない。`/stock-items/x`、`/stock-itemsx`、`/`、`/invite`、`/no-group`、`/login` は一致する。静的アセットと `/api/` は一致しない
- [x] 2.2 matcher の否定先読みに `/stock-items` の完全一致を足す
- [x] 2.3 middleware の `/stock-items` 用 `getSession()` 分岐と、その単体テストを削除する

## 3. cookie が無いときの `/login` へのリダイレクト（D2）

- [x] 3.1 redirects のテストを書く（`unstable_getResponseFromNextConfig`）: cookie なし → `/login` へ 307。`sb-{ref}-auth-token` あり、`sb-{ref}-auth-token.0` だけあり → リダイレクトしない。別プロジェクトの cookie だけ → リダイレクトする。`NEXT_PUBLIC_SUPABASE_URL` 未設定 → 規則なし
- [x] 3.2 `next.config.ts` に redirects を足す（プロジェクト ID は `NEXT_PUBLIC_SUPABASE_URL` から組み立てる）

## 4. `x-pp-authenticated` の廃止（D3）

- [x] 4.1 `getServerAuthBootstrap()` のテストを書き換える: 期限内の cookie（分割なし・複数 chunk）→ `true`、期限切れ・壊れた cookie・cookie なし → `false`、`x-pp-authenticated: 1` を送っても cookie が無ければ `false`
- [x] 4.2 `getServerAuthBootstrap()` を cookie から判定する実装にする
- [x] 4.3 middleware からヘッダーの削除・付与を取り除き、関連テストを直す
- [x] 4.4 `/login`・`/join` 等で `initialAuthenticated` が変わっても表示が変わらないことを確認する

## 5. 期限切れトークンで Go API を呼ばない（D4、D6）

- [x] 5.1 `getInitialStockItems` のテストを足す: 期限切れなら Go API を呼ばずに `null`、取得しなかったことのログが出る。期限内の 401 → `/auth/clear-session`、取得中に期限が切れた場合の 401 → `null` は今のまま
- [x] 5.2 実装する

## 6. スライディング更新（D5）

- [x] 6.1 更新が必要かを判定する純粋関数のテストを書く（半分の手前・ちょうど・超過、`iat`/`exp` が読めない、期限切れ）
- [x] 6.2 判定関数を実装する
- [x] 6.3 `AuthContext` のテストを書く: 起動時に必要なら idle 後に `refreshSession()` が 1 回呼ばれる。不要なら呼ばれない。`visibilitychange` で表示に戻ったときにも判定する。実行中は重ねて呼ばない。失敗しても session は消えない
- [x] 6.4 `AuthContext` に実装する

- [x] 6.5 `useStockItems` はトークンを ref で持ち、取得 effect の依存から外す（トークンの差し替えだけでは Loading にならず、再取得もしない。テスト先行）
- [x] 6.6 スライディング更新に最低間隔（成功から `max((exp - iat) / 2, 10 分)`）と、解決しない `refreshSession()` の 30 秒での解除を足す（テスト先行）

## 7. E2E とドキュメント

- [x] 7.1 テスト設計（proposal.md の「ユーザーシナリオとテスト設計」）に沿って E2E を追加・更新する（cookie なしで `/stock-items` → `/login`、JS 無効のログイン済みで在庫が初期 HTML に入る、期限切れのトークンで在庫が表示されて `/login` へ飛ばされない など）
- [x] 7.2 コード中のコメントのうち、`x-pp-authenticated` や `/stock-items` の middleware 判定に触れているものを直す

## 8. 検証

- [x] 8.1 ローカルで lint・tsc・vitest・E2E（mock）を通す
- [ ] 8.2 PR を作り、GitHub Actions（frontend / backend / e2e）がすべて通ることを `gh pr checks --watch` で確認する
- [ ] 8.3 `opsx:archive` を feature ブランチ上で行ってから PR をマージする
- [ ] 8.4 マージ後、本番で計測する: `/stock-items` の TTFB と全件表示時間（期限内）、期限切れ時の表示、Supabase edge ログの refresh の呼び出し元（`Vercel Edge Functions` が減ること）
