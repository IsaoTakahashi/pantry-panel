## 1. テスト設計

- [x] 1.1 proposal.md に「ユーザーシナリオとテスト設計」を書く（テスト設計のサブエージェント）

## 2. repository

- [x] 2.1 `DeleteUnlessWantToBuy` と `ErrWantToBuy` のテストを testcontainers で書き、失敗することを確かめる
- [x] 2.2 `DeleteUnlessWantToBuy` を実装し、`Delete` をインターフェースと実装から外す
- [x] 2.3 並行の再現テスト（行ロックを持った UPDATE と削除）を書いて通す

## 3. ハンドラ

- [x] 3.1 `Delete` ハンドラのテストを新しい repository の API に合わせて書き直し、失敗することを確かめる
- [x] 3.2 ハンドラを直し、モックの repository を使う他のテストもインターフェースに合わせる
- [x] 3.3 `go test ./...`、`go vet`、golangci-lint（lefthook の backend-lint）を通す

## 4. モデル

- [x] 4.1 conditional モードを 2 ステップ（条件つき削除 → 読み直し）にし、`Get` を外す
- [x] 4.2 設定を D4 の 4 つにし、`expect.tsv` を更新する
- [x] 4.3 `covered.tsv` を `--rehash` し、`tools/tla/check.sh tools/wanttobuy-delete` と `tools/tla/test.sh` を通す
- [x] 4.4 ミューテーションで確かめる：`Current` で削除の条件を外す → `NoWantedDeleted` が破れる。読み直しで行があるときに 500 を返す → `NoRaceServerError` が破れる
- [x] 4.5 README の対応表と反例の要約を更新する

## 5. 仕上げ

- [ ] 5.1 コードレビューのサブエージェントで差分全体を見る
- [ ] 5.2 PR を作り、backend・e2e・formal の CI が通ることを確かめる
- [ ] 5.3 `openspec validate` を通し、ブランチ上で archive する
