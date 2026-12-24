## 1. 切り出し

- [x] 1.1 `classifySessionResult` と `SessionOutcome` を `frontend/src/lib/sessionOutcome.ts` に移して export し、`middleware.ts` から import する。既存の `npm test`（特に `middleware.test.ts`）がそのまま通ることで確認する

## 2. プロパティ

- [x] 2.1 `frontend/src/lib/sessionOutcome.property.test.ts` に、エラーの生成器（auth-js の実クラス、`Error`、`Error` でない値）とラベルを定義し、全域性・fail open・認証済み・未認証の条件を検証する。テストが通ることで確認する
- [x] 2.2 `frontend/src/middleware.property.test.ts` に、unauthenticated × 保護ルートで認証 cookie をすべて期限切れにして `/login` へ redirect すること、undetermined・authenticated では redirect しないことを検証する。テストが通ることで確認する
- [x] 2.3 proposal.md の分布確認表の分類が、それぞれ 1 件以上生成されていることを `await fc.sample` と `expect` で判定する。判定条件を一時的に満たせなくすると落ちることを確認する

## 3. モデルとの対応

- [x] 3.1 `tools/auth-session/covered.tsv` と `.github/workflows/formal.yml` に `frontend/src/lib/sessionOutcome.ts` を足し、README の対応表を直す。`tools/tla/check.sh --rehash tools/auth-session` を実行し、`tools/tla/test.sh` が通ることで確認する

## 4. 検証

- [x] 4.1 `sessionOutcome.ts` / `middleware.ts` を一時的に壊して（proposal.md のミューテーション表の全種類を 1 つずつ）、表どおりに該当する `it` が failed になる／通ることを確認し、元に戻す（変更はコミットしない）。PR に結果を記載する
- [x] 4.2 追加したテストファイルの実行時間が数秒以内であることを確認する
- [ ] 4.3 `npx biome check`・`npx tsc --noEmit`・`npm test` がローカルで通り、push 後に `gh pr checks --watch` で CI（Formal を含む）が通ることを確認する
