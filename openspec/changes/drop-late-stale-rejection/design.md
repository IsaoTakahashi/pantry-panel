## Context

- `useStockItems.ts` は、取得ごとに連番 `fetchId`（`++latestFetchRef.current`）を振り、反映した最大の番号を `lastAppliedRef` に持つ。`applyFetched` は自分より新しい番号が反映済みなら捨てる
- 古い表示でない取得の catch は `if (fetchId < lastAppliedRef.current) return;` で古い失敗を捨てる
- 古い表示用の取得の catch（マウント時の effect）と、online・画面復帰の取り直しの catch は、番号を比べずに `handleStaleRejection(err, groupId)` に進む。`handleStaleRejection` は 401 なら `refreshAccessToken()` を待ち、拒否が確定すると一覧を空にし、保存済みの一覧を消して `onAccessDenied` を呼ぶ

## Goals / Non-Goals

**Goals:**
- 後から始めた取得が反映済みなら、古い表示用の取得の拒否で一覧を消さない（403・401 の両方）

**Non-Goals:**
- #397（古い表示中の変更の後の全件取得の失敗を、変更の失敗として扱う）
- #415（変更の応答が新しい他端末の変更を上書きする）

## Decisions

### D1: `handleStaleRejection` に取得の番号を渡し、反映済みなら捨てる

`handleStaleRejection(err, groupId, fetchId)` にする。

- 入口で `fetchId < lastAppliedRef.current` なら何もせずに返す
- 401 で `refreshAccessToken()` を待った後にも同じ判定をする。更新を待つ間に後の取得が反映されたら、更新が拒否されても消さない。更新できて取り直す場合は、取り直しに新しい番号を振る今の扱いのまま（`applyFetched` が古い番号を捨てる）。取り直しが失敗したときは、取り直しの番号で判定する
- 一覧を消す直前（グループと拒否の確認の後）に、もう一度判定する必要はない。入口と更新後の判定の間に await は無い

呼び出し元は、マウント時の effect の `fetchId` と、取り直しの `fetchId` を渡す。

**ほかの案:**
- 呼び出し元の catch で比べる（Issue の案）: 401 の更新を待つ間に反映される場合を防げない
- 拒否のたびに所属を取り直してから消す: 通信が増え、圏外との区別が複雑になる

### D2: 番号の比較は「反映済みより小さい」

`lastAppliedRef.current` は反映した取得の番号。自分の番号より大きい番号が反映済みなら、その取得は自分より後に始まって成功している。同じ番号はありえない（自分は失敗している）。

## Risks / Trade-offs

- [後の取得が成功した後で、本当に所属を外された] → 後の取得の成功時点では所属していた。外されたことは、次の取得（Realtime の通知、画面復帰）の 403 で分かる
- [サーバーが読んだ順序と、取得を始めた順序は一致しない（#415）] → 後に始めた取得がサーバーで先に読まれ、古い取得が後に読まれて 403 になる、という逆転はありうる。その場合も、次の取得で 403 になって消える。今回は始めた順序での比較に留める
