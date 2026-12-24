# ユーザーシナリオとテスト設計: delete-wanttobuy-race-fix

## 前提（全シナリオ共通）

- スコープの選び方は `specs/testing-strategy.md` の判断ツリーに従う。この change は backend（repository の SQL とハンドラ）とモデルだけを変え、frontend と API の応答の種類（204 / 404 / 409）は変えない
- repository のテストは `backend/repository/stock_item_test.go`（Backend Integration。testcontainers の `postgres:18`、`TestMain` の共有 `testPool`、`setupTestDB` で TRUNCATE してグループを 1 つ作る）。新しい migration は無いので、`TestMain` の migration の並びは変えない
- ハンドラのテストは `backend/handler/stock_item_test.go`（Backend Unit。`mockStockItemRepo` と `setupRouterWithAuth`）。`mockStockItemRepo` の `deleteFn` を `deleteUnlessWantToBuyFn` に置き換える。同じモックを使う `stock_item_property_test.go` もコンパイルが通るように合わせる
- 既存の `TestDelete_Success`・`TestDelete_NotFound`（repository）と `TestDelete`（ハンドラ）は、`repo.Delete` が無くなるので下の新しいテストに置き換える。`TestDelete_NotFound` はエラーの有無しか見ていなかったので、`errors.Is(err, pgx.ErrNoRows)` まで見るようにする
- 並行の再現（B-5、B-6、B-7 の補助）は、別の接続で張ったトランザクションに行ロックを持たせ、`DeleteUnlessWantToBuy` を goroutine で走らせる。**削除がロック待ちに入ったことは `pg_blocking_pids` で確かめてから、相手をコミットする**（下の「行ロックを使うテストの組み立て」）。`time.Sleep` で待ちに入るのを期待する書き方はしない

### 行ロックを使うテストの組み立て

```
tx := pool.Begin(ctx)                 // 相手のトランザクション（PATCH や別の DELETE の代わり）
defer tx.Rollback(ctx)                // Commit 後は何もしない
tx.QueryRow("SELECT pg_backend_pid()").Scan(&pid)
tx.Exec(<行ロックを取る文>)            // UPDATE ... / DELETE ...（まだコミットしない）

done := make(chan error, 1)
go func() { done <- repo.DeleteUnlessWantToBuy(ctxWithTimeout(10s), id, groupID) }()

waitUntilBlockedBy(t, pool, pid, done) // 下を参照
tx.Commit(ctx)
err := <-done                          // 5 秒で来なければ失敗
```

- `waitUntilBlockedBy` は、`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid)))` が true になるまで 10ms ごとに問い合わせる（上限 5 秒、`require.Eventually` 相当）。問い合わせのたびに `done` も見て、待ちに入る前に削除が終わっていたら、その結果をメッセージに入れて即座に失敗させる。`pg_stat_activity` を `wait_event_type = 'Lock'` だけで絞ると、他のテストや autovacuum の待ちを拾うおそれがあるので、相手の pid で絞る
- これで「削除の文が相手のロックを待ち、相手のコミット後に WHERE を評価し直した」手順だけを毎回再現できる。待ちに入らない実装（`SKIP LOCKED`、`NOWAIT`、文の開始時のスナップショットだけで判断するもの）は、待ちの確認で落ちるか、結果の判定で落ちる
- 接続は相手のトランザクション・削除・問い合わせの 3 本を使う。`pgxpool` の既定の上限は `max(4, CPU 数)` なので足りる
- テストは `t.Parallel()` を使わない（既存のテストと同じく、`setupTestDB` が全体を TRUNCATE するため）

---

## フロントエンドシナリオ

### サマリ
| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | 在庫の削除は今までどおり画面から消える（既存の E2E がそのまま通る） | Mock / Preview | E2E（既存） |

### S-1: 在庫の削除は今までどおり画面から消える
**対応する spec:** stock-items-api「Delete stock item」/ Scenario「Successful deletion」

**Given:** ログインして、want to buy でない商品を持っている
**When:**  商品の「削除」を押して確認する
**Then:**  商品が一覧から消える（API は 204）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| E2E Mock / Preview（既存） | `stock-items.spec.ts`「商品を登録して削除できる」、ほかのテストの後片づけでの削除（`stock-items.spec.ts`、`filter.spec.ts`）、`realtime-sync.spec.ts`「Context A で DELETE → Context B からカードが消える」（Realtime を使うので、今と同じ project で走る） | 変更しない。CI の e2e（tasks 5.2）で通ることを確かめる |

**E2E判定:** No（新しい E2E は足さない）
**理由:** Q1 で No。変わるのは SQL とハンドラの分岐で、API の応答の種類も frontend のコードも変わらない（`useStockItems.ts` の `handleConfirmDelete` は失敗をステータスに関係なく「削除できませんでした」と表示する）。want to buy の商品では削除ボタンが disabled（`ItemCard.tsx`、`ItemCard.test.tsx` で確認済み）なので、409 は画面からは競合のときしか起きず、ブラウザで競合を決まった順序で起こす手段が無い。順序は B-5〜B-7 の repository テストとモデルで固定する。204 の経路は既存の E2E が通るので、それで足りる

---

## バックエンドシナリオ

### サマリ
| # | シナリオ | 対応する spec の Scenario | スコープ |
|---|---------|------------------------|---------|
| B-1 | want to buy でない商品を削除すると 204 で、行が消える | Successful deletion | Backend Integration / Unit |
| B-2 | want to buy の商品は 409 で、行は残る | Cannot delete item in shopping list | Backend Integration / Unit |
| B-3 | 無い商品は 404 | Item not found | Backend Integration / Unit |
| B-4 | 他のグループの商品は消えず、want to buy かどうかによらず 404 | （Requirement 本文。L-6 と同じ観点） | Backend Integration |
| B-5 | 削除の文より前に PATCH `wantToBuy=true` がコミットされると、消えずに 409。PATCH がコミット前でロックを持っていても同じ | Item marked want to buy after the request started | Backend Integration / TLA+ |
| B-6 | 同じ商品への DELETE が並行すると、一方は 204、他方は 404。500 は返さない | Concurrent deletes of the same item | Backend Integration / Unit / TLA+ |
| B-7 | 0 行の削除のあと、読み直しで行が見つかれば 409（500 ではない） | Item changed between the delete and the re-read | Backend Unit / TLA+（Integration は補助） |
| B-8 | ハンドラは `Get` を呼ばず、`DeleteUnlessWantToBuy` の結果だけで応答を決める。それ以外のエラーは 500、ID が不正なら 400 | （D2） | Backend Unit |

モデル（`tools/wanttobuy-delete/`）の設定と、上のシナリオの対応は末尾の「モデルの設定との対応」にまとめる。

---

### B-1: want to buy でない商品を削除すると 204 で、行が消える
**Given:** グループに `want_to_buy = false` の商品が 1 件ある
**When:**  `DELETE /api/stock-items/:id`
**Then:**  204。行が DB から消える

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_Success`: `repo.Create` した行に `DeleteUnlessWantToBuy` → `nil`。`repo.List` が空 | `TestDelete_Success` を置き換える |
| Backend Unit | `TestDelete/success`: `deleteUnlessWantToBuyFn` が `nil` → 204。モックに渡った id がパスの id、groupID が認証情報の groupID | — |

---

### B-2: want to buy の商品は 409 で、行は残る
**Given:** グループに `want_to_buy = true` の商品がある
**When:**  `DELETE /api/stock-items/:id`
**Then:**  409、メッセージは今と同じ `Cannot delete item that is marked as want to buy`。行は残る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_WantToBuy`: `repo.Create(..., wantToBuy=true)` の行に `DeleteUnlessWantToBuy` → `errors.Is(err, ErrWantToBuy)`。`repo.Get` で行が残り `WantToBuy == true` | 0 行のときの読み直しが動くことの確認にもなる |
| Backend Unit | `TestDelete/want_to_buy`: `ErrWantToBuy` → 409 とメッセージ。`fmt.Errorf("...: %w", ErrWantToBuy)` で包んだものも 409（`errors.Is` で判定していること） | — |

---

### B-3: 無い商品は 404
**Given:** その ID の行が無い
**When:**  `DELETE /api/stock-items/:id`
**Then:**  404

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_NotFound`: ランダムな UUID で `errors.Is(err, pgx.ErrNoRows)`。`ErrWantToBuy` ではない | `TestDelete_NotFound` を置き換える（今は `assert.Error` だけ） |
| Backend Unit | `TestDelete/not_found`: `pgx.ErrNoRows` → 404 | — |

---

### B-4: 他のグループの商品は消えず、want to buy かどうかによらず 404
**Given:** グループ A に `want_to_buy = false` の商品 X と `want_to_buy = true` の商品 Y がある。リクエストはグループ B の認証情報
**When:**  グループ B として X、Y を削除する
**Then:**  どちらも `pgx.ErrNoRows`（ハンドラでは 404）。X、Y はグループ A に残る

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_OtherGroupItemNotDeletable`: X、Y とも `errors.Is(err, pgx.ErrNoRows)`。グループ A の `repo.List` が 2 件のまま | Y が discriminator。読み直しの `SELECT EXISTS` に `group_id` の条件が無いと、他のグループの行の存在に反応して 409 を返す（存在の漏えい）。X だけでは、削除の文の `group_id` しか確かめられない |

**E2E判定（B-1〜B-4）:** No
**理由:** Q1 で No。SQL の結果とステータスの対応づけで、HTTP のレベルはハンドラのテストで、DB のレベルは testcontainers で確かめられる。204 の画面の流れは S-1 の既存 E2E が見る

---

### B-5: 削除の文より前に PATCH `wantToBuy=true` がコミットされると、消えずに 409
**Given:** `want_to_buy = false` の商品があり、別の端末の PATCH が `want_to_buy = true` にする
**When:**  (a) PATCH のコミットのあとに削除の文が走る。(b) PATCH の `UPDATE` がコミット前で行ロックを持っているあいだに削除の文が走り、そのあと PATCH がコミットする
**Then:**  どちらも行は消えず、`ErrWantToBuy`（409）

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_AfterWantToBuyCommitted`（(a)）: `repo.Update(WantToBuy=true)` のあと `DeleteUnlessWantToBuy` → `ErrWantToBuy`、行が残る | #339 の反例（`Get` → PATCH → `Delete`）で、`Get` が無くなったあとに残る順序。修正前のコードでは、ハンドラの `Get` を通らずに repository を直接呼ぶと消えてしまう順序でもある |
| Backend Integration | `TestDeleteUnlessWantToBuy_WaitsForUncommittedWantToBuy`（(b)）: 相手のトランザクションで `UPDATE stock_items SET want_to_buy = true WHERE id = $1`（未コミット）→ goroutine で削除 → `waitUntilBlockedBy` → `Commit` → `errors.Is(err, ErrWantToBuy)`。`repo.Get` で行が残り `WantToBuy == true` | 削除の文が相手を待ち、コミット後の行で `want_to_buy = false` を評価し直すこと（D3）を実 Postgres で確かめる。SQL から `AND want_to_buy = false` を外すと、待ったあとに行を消して `nil` を返すので落ちる |
| Backend Integration | `TestDeleteUnlessWantToBuy_DeletesAfterUncommittedUnrelatedUpdate`（対照）: 相手が `UPDATE ... SET name = '別名'`（`want_to_buy` は false のまま、未コミット）→ 同じ手順 → `nil`、行が消える | 「ロックを持つ行があれば 409」にする実装（`FOR UPDATE SKIP LOCKED` で 0 行にするなど）を区別する。待ったあとに評価し直していれば消える |
| TLA+ | `Current`（conditional）が `NoWantedDeleted` で pass。`Incident339`（current）が `NoWantedDeleted` で fail | モデルはすべての交互の順序を見る。テストは代表の 2 順序を実 Postgres で固定する |

**E2E判定:** No
**理由:** Q1 で No。ブラウザ 2 つで PATCH と DELETE の順序を決めることはできない。順序を決められるのは、行ロックを持ったトランザクションを使う repository のテストだけ

---

### B-6: 同じ商品への DELETE が並行すると、一方は 204、他方は 404
**Given:** `want_to_buy = false` の商品があり、2 つの端末が同時に削除する
**When:**  一方の削除の文が行を消してコミットする前に、もう一方の削除の文が走る
**Then:**  先の方は 204、後の方は 0 行の削除のあと読み直しで行が無く 404。500 は返さない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Integration | `TestDeleteUnlessWantToBuy_ConcurrentDeleteReturnsNotFound`: 相手のトランザクションで `DELETE FROM stock_items WHERE id = $1`（先の DELETE の代わり、未コミット）→ goroutine で削除 → `waitUntilBlockedBy` → `Commit` → `errors.Is(err, pgx.ErrNoRows)`。行は無い | 先の DELETE を repository のメソッドではなく生の SQL にするのは、autocommit の 1 文ではロックを持ったまま止められないため。先の方の 204 は B-1 で確かめている |
| Backend Unit | B-3 の `TestDelete/not_found`（`pgx.ErrNoRows` → 404）と B-8 の 500 の判定で、0 行の削除が 500 にならないことを HTTP のレベルで押さえる | 修正前は `repo.Delete` の `pgx.ErrNoRows` が 500 になっていた |
| TLA+ | `Current` が `NoRaceServerError` で pass。`Incident339DoubleDelete` が `NoRaceServerError` で fail | — |

2 つの goroutine で同時に `DeleteUnlessWantToBuy` を呼ぶだけのテストは書かない。どちらが先かも、2 つが本当に重なったかも決まらず、重ならなければ B-1 と B-3 を順に呼ぶのと同じになるため。

**E2E判定:** No
**理由:** B-5 と同じ

---

### B-7: 0 行の削除のあと、読み直しで行が見つかれば 409（500 ではない）
**Given:** 削除の文が 0 行を消した（行は want to buy だった、または相手のコミットを待ったあと条件に合わなかった）
**When:**  読み直し（`SELECT EXISTS ... WHERE id = $1 AND group_id = $2`）で行が見つかる。読み直しの前に別の PATCH が `want_to_buy = false` に戻していても同じ
**Then:**  `ErrWantToBuy`（409）。行は消えない。500 は返さない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | `TestDelete/want_to_buy`（B-2）: ハンドラは `ErrWantToBuy` を 409 にする。読み直しで行が見つかった経路の応答はこれだけで決まる | — |
| Backend Integration（補助） | B-2 と B-5 (b) で、「0 行 → 読み直しで行がある → `ErrWantToBuy`」の経路を通る | 読み直しのあいだに相手が `want_to_buy = false` に戻す順序は、repository の 2 つの文のあいだに割り込む手段（フックなど）が無いので、テストでは作らない。テストのためだけにフックを足すことはしない |
| TLA+ | `Current` が `NoRaceServerError` と `NoWantedDeleted` で pass。D4 で conditional の削除を「条件つきの削除」→「読み直し」の 2 ステップにするので、読み直しの前に PATCH（true / false の両方）や別の DELETE が入る順序もすべて検査される | この順序を網羅するのはモデルだけ。tasks 4.4 のミューテーション（読み直しで行があるときに 500 を返す → `NoRaceServerError` が破れる）で、モデルがこの経路を本当に通っていることを確かめる |

**E2E判定:** No
**理由:** B-5 と同じ

---

### B-8: ハンドラは `Get` を呼ばず、結果だけで応答を決める
**Given:** 認証済みのリクエスト
**When:**  `DELETE /api/stock-items/:id`
**Then:**  `repo.Get` は呼ばれない。`DeleteUnlessWantToBuy` が 1 回だけ呼ばれ、その結果で 204 / 404 / 409 / 500 が決まる。ID が UUID でなければ 400 で repository は呼ばれない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | `TestDelete` のすべてのサブテストで、`getFn` を `t.Errorf("Get must not be called")` にする | `getFn` を nil のままにすると、呼ばれたときに nil の関数呼び出しでパニックし、何が悪いのか分かりにくい。明示的に失敗させる |
| Backend Unit | `TestDelete/internal_error`: `errors.New("connection refused")` → 500、メッセージ `Internal Server Error` | 競合以外のエラーは今までどおり 500 |
| Backend Unit | `TestDelete/invalid_id`: `/api/stock-items/invalid-uuid` → 400。`deleteUnlessWantToBuyFn` の呼び出し回数が 0 | 既存のサブテストを、呼び出し回数まで見るように直す |

**E2E判定:** No
**理由:** Q1 で No。ハンドラの分岐だけの話

---

## テストの有効性確認

実装を一時的に壊して、次のテストが落ちることを確かめる。書き換えはコミットせず、結果を PR に書く。

| ミューテーション | 落ちるべきテスト | 落ちないはずのもの |
|----------------|----------------|------------------|
| 削除の SQL から `AND want_to_buy = false` を外す | `TestDeleteUnlessWantToBuy_WantToBuy`、`_AfterWantToBuyCommitted`、`_WaitsForUncommittedWantToBuy`（いずれも行が消えて `nil`） | `_Success`、`_NotFound`、`_OtherGroupItemNotDeletable`、`_ConcurrentDeleteReturnsNotFound`、`_DeletesAfterUncommittedUnrelatedUpdate` |
| 0 行のとき読み直さず、常に `pgx.ErrNoRows` を返す | `_WantToBuy`、`_AfterWantToBuyCommitted`、`_WaitsForUncommittedWantToBuy` | `_Success`、`_NotFound`、`_OtherGroupItemNotDeletable`、`_ConcurrentDeleteReturnsNotFound` |
| 0 行のとき読み直さず、常に `ErrWantToBuy` を返す | `_NotFound`、`_OtherGroupItemNotDeletable`、`_ConcurrentDeleteReturnsNotFound` | `_Success`、`_WantToBuy`、`_WaitsForUncommittedWantToBuy` |
| 読み直しの SQL から `AND group_id = $2` を外す | `_OtherGroupItemNotDeletable`（Y で 409 になる） | 他の repository のテスト |
| 削除を `FOR UPDATE SKIP LOCKED` の副問い合わせで絞る（ロック中の行を飛ばす） | `_DeletesAfterUncommittedUnrelatedUpdate`、`_ConcurrentDeleteReturnsNotFound`、`_WaitsForUncommittedWantToBuy`（どれも待ちに入らず、読み直しで行が見えて `ErrWantToBuy` を返すので、`waitUntilBlockedBy` か結果の判定で落ちる） | `_Success`、`_NotFound`、`_WantToBuy` |
| ハンドラで `pgx.ErrNoRows` を 500 にする | `TestDelete/not_found` | `TestDelete/success`、`/want_to_buy` |
| ハンドラで `ErrWantToBuy` を 500 にする | `TestDelete/want_to_buy` | `TestDelete/success`、`/not_found` |
| ハンドラで先に `h.repo.Get` を呼ぶ | `TestDelete` の全サブテスト（`invalid_id` を除く） | — |

モデルのミューテーションは tasks 4.4 のとおり（`Current` で削除の条件を外す → `NoWantedDeleted` が破れる。読み直しで行があるときに 500 を返す → `NoRaceServerError` が破れる）。

## モデルの設定との対応

| 設定 | Mode | 期待 | 対応するシナリオ | wanttobuy-delete-model の Scenario |
|------|------|------|----------------|-----------------------------------|
| `Current` | conditional（2 ステップ、`Get` なし） | pass：`TypeOK`、`NoWantedDeleted`、`NoRaceServerError`、`EventuallyResponds` | B-5、B-6、B-7 | 「want to buy の商品は削除されない / 今のコード」「並行する削除で 500 を返さない / 今のコード」「リクエストはいずれ応答する」 |
| `Incident339` | current | fail：`NoWantedDeleted` | B-5 の修正前 | 「want to buy の商品は削除されない / #405 の修正前のコード」 |
| `Incident339DoubleDelete` | current | fail：`NoRaceServerError` | B-6 の修正前 | 「並行する削除で 500 を返さない / #405 の修正前のコード」 |
| `FixSelectForUpdate` | forUpdate | pass | （採らなかった案） | 「行ロックを取る修正案」「並行する削除で 500 を返さない / 修正案」 |

モデルの検査は `tools/tla/check.sh tools/wanttobuy-delete`（CI の `formal.yml`）。`covered.tsv` のハッシュは `--rehash` で更新し、モデルが `backend/handler/stock_item.go` と `backend/repository/stock_item_pg.go` の変更を見逃していないことを CI で見張る。
