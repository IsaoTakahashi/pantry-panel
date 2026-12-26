## Context

- `fetchStockItems` は `signal: AbortSignal.timeout(STOCK_ITEMS_FETCH_TIMEOUT_MS)`（10 秒）。打ち切られると fetch は `TimeoutError`（DOMException）で reject する
- `updateStockItem` の呼び出し元は `useStockItems.ts` の 4 か所（作成時の画像、編集、トグル、画像の設定）。どれも例外を失敗として扱う
- backend は 25 秒で 503 を返す。クライアントの 10 秒はそれより短い

## Decisions

1. **10 秒にし、定数を一覧の取得と共有する**。`STOCK_ITEMS_FETCH_TIMEOUT_MS` を、取得と更新の両方で使う名前（例: `STOCK_ITEMS_REQUEST_TIMEOUT_MS`）に改める。Lambda のコールドスタートを含めても通常は数秒で返るので、10 秒で正常な応答を打ち切ることはまずない
   - 代案: 25 秒（backend に合わせる）。保留中に操作できない時間が長く、採らない
2. **打ち切りは例外のまま投げ、呼び出し元を変えない**。`TimeoutError` を別の型に包まない。呼び出し元はどれも例外の種類で分岐していない
3. **テストは `AbortSignal.timeout` を spy して確かめる**。jsdom・Node 26 では、vitest の偽のタイマーを 10 秒進めても `AbortSignal.timeout` は打ち切られない（テスト設計で実測）。そこで `AbortSignal.timeout` を spy して `AbortController` の signal を返させ、(1) 10_000 で呼ばれ、その signal がそのまま fetch に渡ること、(2) その signal を `TimeoutError` で打ち切ると `updateStockItem` が包まれないまま reject することを確かめる。定数の改名にあわせて、`fetchStockItems` の既存のテスト（`expect.any(AbortSignal)` だけを見ている）も (1) と同じ形に強める
   - フック・画面: 例外の種類で分岐していないので、PATCH の reject で保留が外れる #408 の S-2 などの既存のテストで足りる。新しいテストは足さない
4. **打ち切ったときにモーダルに出る文言は、今のまま受け入れる**。`EditItemModal` と `CreateItemModal` は `error.message` をそのまま表示するので、打ち切られるとブラウザごとの英語の文言（Chrome では "signal timed out"、Safari では "The operation timed out." など）が出る。今も通信が切れると "Failed to fetch" などの英語が出ており、新しい種類の問題ではない。日本語の文言にそろえるのは別に扱う
   - 作成時の画像の更新が打ち切られると、商品は作られたのにエラーが出て、送り直すと 409「その商品は登録済みです」になることがある。今も通信が切れれば同じ

## Risks / Trade-offs

- [打ち切ったあとにサーバーでコミットされる] → トグルは #338 の取り直しで落ち着く。編集・画像は次の取り直しまで古い表示のことがある（今も応答前に通信が切れれば同じ）
- [打ち切りのあとの取り直しが、サーバーのコミットより前に読まれる] → backend は最大 25 秒まで処理を続けるので、#338 の取り直しが古い値を返すことがある。その場合トグルは一時的に押す前の値で落ち着き、コミット後の Realtime の取り直しでサーバーの値に直る
