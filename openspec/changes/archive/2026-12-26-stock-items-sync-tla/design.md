## Context

- 今のモデル（#318）：一覧と DB を版番号 1 つで表し、取得の種類（realtime / mutation / token）ごとの守り方（Guard）を比べる。トークン更新のたびに取り直す前提
- 今のコード（`frontend/src/app/stock-items/useStockItems.ts`）
  - 取得は 1 本の連番 `latestFetchRef`。応答は `applyFetched` で、`lastAppliedRef` より古ければ捨てる。グループが違えば捨てる
  - 変更の成功は `applyMutation` → `applyLocal`：手元の一覧に変更を当て、連番を 1 つ進めて `lastAppliedRef` にする。進行中の取得があった（`latestFetchRef > lastAppliedRef`）ときだけ取り直す（#371、#378）
  - 買いたいの切り替え（`handleToggleWantToBuy`）は、送信前に画面へ反映する（連番は進めない）。失敗したら元の値に書き戻し、連番に乗せて取り直す（#389）
  - Realtime の通知（`handleRealtimeChange`、`useStockItemsRealtime.ts` の postgres_changes と SUBSCRIBED）ごとに取り直す
  - トークン更新では取り直さない（#362。トークンは ref）
- 共通の検査基盤 `tools/tla/check.sh` と `formal.yml` は #317 で作った

## Goals / Non-Goals

**Goals:**
- 今のコードで「落ち着いたら一覧が DB と一致する」を確かめる
- 過去の不具合（Issue #338 の逆順応答（#367 で連番が入る前）、#389 の前の書き戻し）を反例として再現し、モデルの妥当性を示す
- 共通の基盤と CI に移す

**Non-Goals:**
- グループの切り替えと推測グループ（#319 で扱う）
- 古い一覧（保存済み HTML）を表示している間の取り直し（`staleActiveRef`、online / 画面復帰）。必要なら後の Issue
- 通信の失敗（Realtime の取り直しの `.catch(() => {})`）。失敗が続くと一致しないのは自明なので、取得は必ず応答する前提にする
- 401 / 403 による消去

## Decisions

### D1. 一覧の表し方
書き込みを、コミットされた順に番号を振った「書き込み」の集合で表す。

- `db`：コミット済みの書き込みの集合
- `shown`：画面の一覧に反映済みの書き込みの集合。取得の応答は、サーバーが読んだ時点の `db` で置き換える
- 手元への反映（`applyLocal`）は、和集合ではなく「行の置き換え」として表す：`shown' = ((shown \ X) ∪ Y) ∪ {w}`。`addStockItem` / `replaceStockItem` は、API の応答（その書き込みのコミット時点の行全体、`UPDATE ... RETURNING`）で商品を置き換えるので、同じ商品へのより新しい書き込みがすでに画面にあれば消える（X ⊆ `shown` のうち w より後の書き込み）。また、同じ商品へのより古い書き込みでまだ画面に無いものは入る（Y ⊆ `db \ shown` のうち w より前の書き込み）。どの書き込みが同じ商品かはモデルに持たないので、X と Y はどの部分集合も取りうる（広めに表す）
- 切り替えの先行反映は、まだコミットされていない「意図」を表す印 `optimistic` で表す（`shown` には入れない）。書き戻しは、クリック時の一覧 `base` の値に戻すので、クリック後に画面に入った書き込み（自分や他の端末の切り替え）が消えうる（`shown \ base` の部分集合を消す。自分の作成・保存・画像・削除は既存の商品の want_to_buy を変えないので除く）
- 性質 `SettledShowsLatest == Settled => shown = db /\ optimistic = {}`

版番号だと「古い一覧に自分の変更だけを当てた」状態を表せないため、集合にする。書き込みが何の値かは見ない。性質は「どの書き込みまで見えているか」で判定する。

### D2. 書き込みの種類
- 他の端末の書き込み：コミットされ、Realtime の通知が 1 つ増える
- 自分の変更（作成・保存・削除・画像）：コミットされ、Realtime の通知が 1 つ増え、応答が届くと `applyLocal`
- 自分の切り替え：先行反映 → 結果は非決定的に 3 通り（成功：コミットして `applyLocal`／失敗：コミットされず書き戻して取り直し／応答だけ失敗：コミットされたが書き戻して取り直し）。コミットされれば Realtime の通知が増える
- 書き込みの数は、他の端末・自分の変更・自分の切り替えごとに定数 `MaxRemote`・`MaxMutations`・`MaxToggles` で抑える

### D3. 取得
発行 → サーバーが読む（`db` のスナップショット、1 ステップ）→ 応答、の 3 ステップ。発行時に連番を振る。応答時の破棄の規則はモード（定数 `Guard`）で切り替える。

- `"shared"`（今のコード）：連番 < `lastApplied` なら捨てる
- `"none"`（#367 で連番を入れる前。Issue #338 の逆順の上書き）：捨てない
- `"perPath"`（採らなかった案）：取得の種類ごとの最新反映と比べる

`applyLocal` は連番を 1 つ進めて `lastApplied` にし、進行中の取得があれば取り直しを発行する（`"shared"` 以外のモードでも同じ動きにするかは実装で決め、README に書く）。

### D4. 切り替え失敗後の取り直し
定数 `RefetchAfterToggleFailure`（BOOLEAN）。TRUE が今のコード、FALSE が #389 の前。

### D5. 設定と期待
定数 `OverwriteNewer`（BOOLEAN）で、`applyLocal` が新しい書き込みを消すか（X）を切り替える。TRUE が今のコード。

| 設定 | Guard | RefetchAfterToggleFailure | OverwriteNewer | 期待 |
|---|---|---|---|---|
| Current | shared | TRUE | TRUE | fail：SettledShowsLatest（既知の発見 #415。#415 を直したら pass に変える） |
| CurrentNoOverwrite | shared | TRUE | FALSE | pass：TypeOK, SettledShowsLatest（#415 の修正の目標。他の経路が成り立つことを守る） |
| Incident338 | none | TRUE | FALSE | fail：SettledShowsLatest |
| Incident389 | shared | FALSE | FALSE | fail：SettledShowsLatest |
| PerPathGuard | perPath | TRUE | FALSE | fail：SettledShowsLatest |

fail の 3 設定は `OverwriteNewer = FALSE` にして、#415 の経路で先に破れないようにする。旧モデルの `Fixed.cfg`、`RealtimeOnlyGuard.cfg` は消す。各設定が期待どおりの理由で破れる（別の経路で偶然破れていない）ことを、反例の手順を読んで確かめる。

### D6. 置き場所と CI
`tools/auth-session/` と同じ形にする。`covered.tsv`：`useStockItems.ts`、`useStockItemsRealtime.ts`、`stockItemsList.ts`（`applyLocal` の行の置き換えはここにある）。`StockItemsClient.tsx` は `initialItems` を渡すだけなので入れない。旧モデルにあった backend の 2 ファイルは、GET が 1 文の SELECT であることしか使わないので外す（README に前提として書く）。`formal.yml` に paths と `if: ${{ !cancelled() }}` の step を足す。

## Risks / Trade-offs

- [書き込みの値を見ない抽象] 同じ商品への書き込みの上書き関係は、X / Y の部分集合で広めに表す。広めに表すと、実際には起きない手順で反例が出ることはあっても、起きる手順を見落とすことはない。逆に `applyLocal` を `shown ∪ {w}`（和集合）で表すと、置き換えで新しい書き込みが消える手順がモデルから無くなり、#415 が隠れて `Current` が pass する。和集合は実際の挙動より狭いので、pass は安全側にならない
- [状態空間] 書き込み 3 つでも、Realtime の通知ごとの取得が並行して `CurrentNoOverwrite` で約 214 万状態（手元で 6 秒）になる。CI はこのまま回す。`"shared"` のときだけ使える VIEW（捨てられることが決まった取得の中身と連番の絶対値を同一視）で約 10 分の 1 になるが、連番による破棄を前提にするので、破棄の規則が壊れても気づけない。VIEW は上限を広げて手元で回すときだけに使う
