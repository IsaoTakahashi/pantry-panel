## 1. テスト設計（test-design サブエージェント）

- [x] 1.1 specs の各 Scenario を、単体（vitest）・E2E（Playwright）・本番計測のどれで確かめるか対応表にし、tasks.md の末尾か PR 説明に残す。各 Scenario に検証手段が 1 つ以上あることを確認する
- [x] 1.2 2〜5 の実装に先立つ失敗するテストを書き、`npm test` で意図どおり失敗することを確認する

## 2. 保存の判定と破棄（純粋関数・共通関数）

- [x] 2.1 HTML 本文が保存してよい在庫一覧か（目印 `data-stock-snapshot-at` の有無）と、ログイン画面・グループなし画面への `NEXT_REDIRECT` かを判定する純粋関数を作り、目印あり・目印なし・転送・エラー本文の単体テストが通ることを確認する
- [x] 2.2 `clearStockItemsPageCache()` を作り（`caches` がない環境では何もしない）、`pantry-stock-items-page` が削除される単体テストが通ることを確認する

## 3. Service Worker

- [x] 3.1 `sw.ts` に `/stock-items` の document 用 StaleWhileRevalidate 規則（キャッシュ名 `pantry-stock-items-page`、検索文字列を落としたキャッシュキー）を既存の NetworkFirst 規則の前に追加し、`/stock-items` 以外のドキュメントは NetworkFirst のままであることをテストかビルド後の確認で示す
- [x] 3.2 `cacheWillUpdate` で 2.1 の判定を使い、正常な応答だけを保存し、転送の応答なら既存エントリを消す。プラグインの単体テストが通ることを確認する
- [x] 3.3 `npm run build` が通り、生成された pre-cache manifest に `/stock-items` の HTML が含まれないことを確認する

## 4. 描画時刻と古さの印

- [x] 4.1 `page.tsx` で在庫取得後に `renderedAt` を取り `StockItemsClient` に渡す。`initialItems` が非 null のときだけ `data-stock-snapshot-at` を出す。`npm run dev` で Cache Components の検証エラーが出ないこと、`e2e/ssr-stock-items.spec.ts` が通ることを確認する
- [x] 4.2 mount 後に `renderedAt` と現在時刻を比べて古さを判定し（しきい値 10 秒）、経過時間の文言（たった今 / N分前 / N時間前 / N日前）を作る。境界値の単体テストと、hydration 警告が出ないことを確認する
- [x] 4.3 案 D の印（ヘッダーのバッジ、読み込みバー、一覧の減光、`prefers-reduced-motion` 対応）を実装し、古いときだけ出て新しいときは出ないことをコンポーネントテストで確認する

## 5. 最新への差し替えと順序ガード

- [x] 5.1 `useStockItems` の取得（メイン・Realtime 再取得・古い表示時の取得）を 1 本の連番で順序ガードし、後に始めた取得の結果だけが反映される単体テスト（応答を逆順に解決させる）が通ることを確認する
- [x] 5.2 古いときは `initialItems` があってもマウント直後に取得し、成功で一覧を置き換えて印を消す。新しいときは今までどおり取得を飛ばす。両方の単体テストが通ることを確認する
- [x] 5.3 ネットワーク失敗では一覧と印を残しページ全体のエラーにしない、401 はトークンを 1 回更新して取り直し、それでも 401 なら保存済みの一覧を消してサインアウトする。403 は保存済みの一覧を消すだけ（移動は AuthGuard）。それぞれの単体テストが通ることを確認する

## 6. 破棄の呼び出し

- [x] 6.1 `AuthContext` の `signOut`（Supabase のサインアウトより前）と `switchGroup`、ログインの開始時（OAuth へ移る前）、グループ参加の成功時、`/auth/clear-session` へ移る前で `clearStockItemsPageCache()` を呼ぶ。各経路で保存済みの一覧が消える単体テストが通ることを確認する
- [x] 6.2 破棄より前に始まった裏の取り直しは保存しない（design D7）。破棄の後に古い取り直しが完了しても保存されない単体テストが通ることを確認する

## 7. 結合確認

- [x] 7.1 `npm run lint`・`npx tsc --noEmit`・`npm test` がすべて通ることを確認する
- [x] 7.2 （ローカルではなく PR の Vercel preview で、ログイン済みの実機 Chrome により実施。2 回目の表示・印・グループ切り替え・圏外・サインアウトを確認済み）本番ビルドをローカルで起動し、SW 有効のブラウザで 2 回目の `/stock-items` が保存済み HTML から出て、印が出て、最新取得後に消えることを実際に操作して確認する（テスト用グループを使う）
- [x] 7.3 コードレビュー（code-review サブエージェント）の指摘を判断・反映し、PR の GitHub Actions（frontend / backend / e2e）がすべて通ることを確認する

## 8. 公開後の計測

- [ ] 8.1 本番デプロイ後、変更前と同じ方法（デスクトップ、SW あり、2 回目以降、n≥7）で「最初の在庫カードまで」と「最新が届くまで」を測り、中央値が約 22ms 以内かを Issue #360 に報告する。CPU 4 倍遅くした値と実機の数字は参考として添える
