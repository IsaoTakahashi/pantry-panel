## Why

`/stock-items` で保存済みの古い一覧を表示している間に始めた取得が、後から始めた取得の成功（新しい一覧の反映）より後に 403 で届くと、新しい一覧が消え、保存済みの一覧も消され、`onAccessDenied(403)` が呼ばれる（Issue #396）。後の取得の成功で所属は確かめられているのに、古い取得の拒否で消してしまう。401 の経路（更新後も 401、更新の拒否）も同じく、反映済みの取得と比べていない。古い表示でない取得の失敗は、連番（`fetchId < lastAppliedRef.current`）で捨てているので、古い表示用の取得だけ扱いが違う。

## What Changes

- 古い表示用の取得（マウント時の取得、online・画面復帰の取り直し）が失敗したとき、それより後に始めた取得がすでに反映済みなら、その失敗を捨てる。一覧を消さず、`onAccessDenied` も呼ばない
- 401 でトークンを更新する場合、更新を待つ間に後の取得が反映されたら、更新の結果に関わらず一覧を消さない
- 最新の取得の拒否は、これまでどおり一覧を消してグループなし画面・ログイン画面へ移す

## Capabilities

### New Capabilities

なし

### Modified Capabilities

- `stock-items-cached-display`: 「最新の取得が拒否されたら保存済みの一覧を消す」に、新しい一覧を反映した後に届いた古い取得の拒否を無視するシナリオを足す

## Impact

- `frontend/src/app/stock-items/useStockItems.ts`（`handleStaleRejection` と、その呼び出し元 2 か所）とテスト
- TLA+ の `covered.tsv`（`auth-session`、`active-group`、`stock-items-sync`）が `useStockItems.ts` を対象にしているので、ずれの警告を確かめて `--rehash` する
- API・依存の変更なし

## ユーザーシナリオとテスト設計

フロントエンド（`useStockItems`）だけの変更。バックエンドのシナリオはない。シナリオは少ないので `e2e-design.md` には切り出さない。

「古い取得」は、保存済みの一覧を表示している間に始めた取得（マウント時の取得、または online・画面復帰の取り直し）。「新しい取得」はそれより後に始めた取得。応答の順序は deferred promise で決める（`useStockItems.stale.test.ts` の `deferred`・`renderStale`・`captureRealtimeCallback` を使う）。

| ID | 手段 | シナリオ | 確かめること | main |
|----|------|---------|-------------|------|
| S-1 | Hook（`useStockItems.stale.test.ts`） | 古い表示でマウントし、マウント時の取得 A が保留のまま Realtime の再取得 B を起こす。B が成功して反映された後、A が 403 で届く | `items` は B の一覧のまま、`staleAgeMs` は null、`clearStockItemsPageCache` と `onAccessDenied` は呼ばれない | RED |
| S-2 | Hook（stale） | S-1 の B を online の取り直しにする（A の保留中に `online` を送る） | S-1 と同じ | RED |
| S-3 | Hook（`useStockItems.mutation.test.ts`） | 古い表示で A が保留のまま、(a) 削除を確定して全件取得 B が成功、(b) 買いたいの切り替えが失敗して取り直し B が成功。その後 A が 403 で届く。`onAccessDenied` を渡す | S-1 と同じ（(b) の B は切り替えを戻した一覧） | RED |
| S-4 | Hook（stale） | S-1 の A が 401 で届く（B の反映後） | S-1 と同じ。加えて `refreshAccessToken` を呼ばない | RED |
| S-5 | Hook（stale） | A が 401 で届き、`refreshAccessToken` を保留にしている間に Realtime の B が反映され、その後に更新が `denied` になる | S-1 と同じ。取り直し（3 回目の `fetchStockItems`）はしない | RED |
| S-6 | Hook（stale） | A が 401、更新は `refreshed`、更新後の取り直し R を保留にする。R を始めた後に Realtime の B を起こして反映し、その後に R が 401 で届く | S-1 と同じ | RED |
| S-7 | Hook（stale） | 古い表示の取得 A が圏外で失敗し、`online` で取り直し C を始める。C が 401 で届き、`refreshAccessToken` を保留にしている間に Realtime の B が反映され、その後に更新が `denied` になる | S-1 と同じ | RED |
| S-8 | Hook（stale） | S-7 と同じく C の保留中に B が反映され、その後に C が 403 で届く | S-1 と同じ | 回帰（今も通る） |
| S-9 | Hook（stale） | A が保留のまま Realtime の B を始めるが B は届かない（`new Promise(() => {})`）。A が 403 で届く | `items` は空、`clearStockItemsPageCache` 1 回、`onAccessDenied(403)` 1 回 | 回帰 |
| S-10 | Hook（stale） | B が先に圏外で失敗し、その後 A が 403 で届く | S-9 と同じ | 回帰 |
| S-11 | Hook（stale） | A が 401 で届き、更新を待つ間に Realtime の B を始める。更新は `refreshed`、取り直し R を始めた後に B が反映され、R が 401 で届く | 一覧は B のまま消えず、`clearStockItemsPageCache`・`onAccessDenied` は呼ばれない（取り直しの失敗も元の取得 A の番号で判定する。design D1） | RED |

既存のテストを、最新の取得の拒否と圏外の回帰の確認としてそのまま使う（新しくは書かない）:

- 403 で一覧と保存済みの一覧を消し、`onAccessDenied(403)` を呼ぶ: stale.test「拒否された最新の取得: 403」「拒否が確定したあとの一覧」
- 更新後も 401・更新が `denied` で消して `onAccessDenied(401)`: stale.test「拒否された最新の取得: 401」の 2 件
- 更新後の取り直しが圏外・更新が圏外なら一覧と印を残す: 同「401」の圏外の件と「401 で更新が圏外のとき」
- online の取り直しが 401 で更新も `denied` なら消す: 同「通信が戻ったとき」の件

注:

- S-7・S-8: online の取り直しの catch は、B の反映で印が消えると `disposed` で `handleStaleRejection` に入らない。そのため 403（S-8）は今も捨てられ、`handleStaleRejection` に入った後に B が反映される 401 の経路（S-7）だけが落ちる
- S-9 は、`lastAppliedRef`（反映済み）ではなく `latestFetchRef`（始めた最大）と比べる誤りを防ぐ
- S-11: B は A より後、R より前に始まり、R より先に反映される。R の番号で比べると R が新しいので消えてしまう。仕様の「新しい一覧を反映した後に届いた古い取得の拒否は無視する」（B は A より後に始まり、A は更新後も 401）に従い、design D1 では取り直しの失敗も元の取得 A の番号で判定すると決めたので、消さない
- テストは `items`・`staleAgeMs`・`clearStockItemsPageCache`／`onAccessDenied`／`refreshAccessToken`／`fetchStockItems` の呼び出しだけを見る。ref は見ない
- RED の確認は今の `main` の `useStockItems.ts` で行う（S-1〜S-7 が落ち、S-8〜S-10 は今も通る）
- e2e は足さない。2 つの取得の応答の順序に依存し、Playwright では順序を安定して作れない。フックのテストで同じ結果（一覧・消去・`onAccessDenied`）を確かめられ、`onAccessDenied` から画面遷移への配線は変えない
