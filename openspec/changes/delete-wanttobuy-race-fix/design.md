## Context

- 今の `Delete` ハンドラ（`backend/handler/stock_item.go`）：`repo.Get` → `WantToBuy` なら 409 → `repo.Delete`。`repo.Delete` のエラーはすべて 500
- `repo.Delete`（`backend/repository/stock_item_pg.go`）：無条件の `DELETE`。0 行なら `pgx.ErrNoRows`。他に呼び出し元は無い（グループ削除は `group_pg.go` で独自の SQL を使う）
- frontend（`useStockItems.ts` の `handleConfirmDelete`）は、削除の失敗をステータスに関係なく「削除できませんでした」と表示する
- #339 のモデル `tools/wanttobuy-delete/` で、条件つき削除（案 A）と `SELECT ... FOR UPDATE`（案 B）のどちらも約束を守ることを確認済み。ユーザーは案 A を選んだ

## Goals / Non-Goals

**Goals:**
- どの順序でも want to buy の商品を DELETE が消さない
- 並行する DELETE・PATCH があっても、DELETE が 500 を返さない
- 修正後のコードをモデルの `Current` に反映し、CI の検査を今のコードに合わせる

**Non-Goals:**
- frontend の変更（エラー表示の出し分けなど）
- 404 / 409 の厳密さ。0 行の削除のあとの読み直しまでに状態が変わると、want to buy でなくなった商品にも 409 を返すことがある。データは消えないので受け入れる
- グループ削除

## Decisions

### D1. repository の API
`Delete` を次に置き換える。

```go
var ErrWantToBuy = errors.New("stock item is marked as want to buy")

// DeleteUnlessWantToBuy は、want_to_buy = false の行だけを 1 文で削除する。
// 0 行なら読み直し、行が無ければ pgx.ErrNoRows、あれば ErrWantToBuy を返す。
DeleteUnlessWantToBuy(ctx context.Context, id, groupID uuid.UUID) error
```

- 削除：`DELETE FROM stock_items WHERE id = $1 AND group_id = $2 AND want_to_buy = false`
- 0 行のとき：`SELECT EXISTS(SELECT 1 FROM stock_items WHERE id = $1 AND group_id = $2)`。false → `pgx.ErrNoRows`、true → `ErrWantToBuy`（読み直したときの `want_to_buy` の値は見ない。false でも「状態が変わったので消さなかった」として 409）
- 代替案：CTE で削除と存在確認を 1 文にする。CTE の SELECT は文の開始時のスナップショットを見るので、行ロック待ちのあとの再評価と食い違い、かえって分かりにくい。採らない

### D2. ハンドラ
`Get` を呼ばずに `DeleteUnlessWantToBuy` を呼ぶ。`nil` → 204、`pgx.ErrNoRows` → 404、`ErrWantToBuy` → 409（今と同じメッセージ）、その他 → 500。

### D3. Postgres の意味論
1 文の条件つき `DELETE` は、並行する `UPDATE` が更新中の行に当たると相手のコミットを待ち、更新後の行で `want_to_buy = false` を評価し直す（READ COMMITTED）。なので「確認と削除のあいだに PATCH が入る」余地が無い。並行する別の DELETE が先に消した場合は 0 行になり、読み直しで 404 になる。

### D4. モデルの更新
- `Mode = "conditional"` の削除を、修正後のコードどおり 2 ステップにする：条件つきの `DELETE`（1 行消えたら 204）→ 0 行なら別のステップで読み直し（行が無ければ 404、あれば 409）。今は 1 つの action で決めているので、読み直しのあいだに PATCH や別の DELETE が入る手順を検査できていない
- conditional モードの `Get` ステップは無くす（ハンドラが `Get` を呼ばなくなるため）
- 設定：

| 設定 | Mode | Deletes / Patches | 期待 |
|---|---|---|---|
| Current | conditional | {d1, d2} / {p1, p2} | pass：TypeOK, NoWantedDeleted, NoRaceServerError, EventuallyResponds |
| Incident339 | current | {d1} / {p1} | fail：NoWantedDeleted |
| Incident339DoubleDelete | current | {d1, d2} / {} | fail：NoRaceServerError |
| FixSelectForUpdate | forUpdate | {d1, d2} / {p1, p2} | pass（採らなかった案として残す） |

- `FixConditionalDelete` は `Current` と同じになるので消す。`CurrentDoubleDelete` は `Incident339DoubleDelete` に改名する
- `LockSound` は forUpdate でしか意味を持たないので、`FixSelectForUpdate` にだけ残す
- `covered.tsv` を `--rehash` で更新する。README の対応表と反例の要約を、修正後のコードに合わせる

### D5. テスト
- repository（testcontainers の実 Postgres）：want_to_buy = false の行は消える、true の行は消えず `ErrWantToBuy`、無い行は `pgx.ErrNoRows`、他のグループの行は消えず `pgx.ErrNoRows`。並行の再現として、別の接続で `BEGIN; UPDATE ... SET want_to_buy = true` を実行して行ロックを持ったまま `DeleteUnlessWantToBuy` を goroutine で走らせ、`COMMIT` 後に削除されていないこと・`ErrWantToBuy` であることを確かめる
- ハンドラ（モック）：nil → 204、`pgx.ErrNoRows` → 404、`ErrWantToBuy` → 409、その他 → 500。`Get` を呼ばないこと
- 細かいテストの組み立ては、テスト設計のサブエージェントが proposal に書く

## Risks / Trade-offs

- [409 の意味が少し広がる] 読み直しまでのあいだに状態が変わると、want to buy でない商品にも 409 を返しうる → frontend の表示は同じで、データは消えない。モデルで 500 にならないことを確かめる
- [並行テストの不安定さ] 行ロックを使う再現テストは、goroutine が待ちに入ったことを確実に知る手段が無い → `pg_stat_activity` の `wait_event_type = 'Lock'` を待つか、待ちに入らなくても結果が同じ（UPDATE が先にコミットされて 409）になる組み立てにする。テスト設計で決める
