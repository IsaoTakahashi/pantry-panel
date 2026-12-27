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
