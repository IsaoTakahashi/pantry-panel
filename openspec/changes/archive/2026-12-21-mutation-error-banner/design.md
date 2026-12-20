## Context

背景は proposal.md の Why を参照。`useStockItems` は `error` 1 つで、一覧の取得の失敗と変更の失敗の両方を表している。`StockItemsClient` は `loading` → `error`（「商品を取得できませんでした」）→ 一覧、の順に描き分けるので、変更が失敗すると一覧が消える。

承認済みの設計書: `docs/superpowers/specs/2026-12-20-mutation-error-banner-design.md`

## Goals / Non-Goals

**Goals:**
- 変更の失敗と一覧の取得の失敗を、別の state に分ける

**Non-Goals:**
- `handleSave` の失敗時の動き（#377）
- 共通のトースト・通知の仕組みを作ること

## Decisions

### D1. 変更の失敗は `mutationError` に入れ、`error` には触らない
5 つのハンドラの catch で `setMutationError("<操作ごとの文言>")` を呼び、`setError` は呼ばない。成功時は `setError(null)` をやめて `setMutationError(null)` にする（取得の失敗表示を変更の成功で消す理由がないため）。

代替案: `error` に種類（`{ kind: "fetch" | "mutation", message }`）を持たせる。1 つの state で両方が同時に起きる場合（取得に失敗した状態で変更も失敗）を表せず、描き分けの条件も複雑になるので採らない。

### D2. 文言は操作ごとの固定文言にする
サーバーの `err.message`（英語や HTTP ステータスを含むことがある）は出さない。何に失敗したかがユーザーに分かれば十分なため。

### D3. 帯は一覧を描く枝の中、FilterBar の上に置く
`loading` や取得失敗の表示のときは一覧がないので、帯も出さない。帯は `role="alert"` の要素で、× ボタン（`aria-label="エラーを閉じる"`）が `dismissMutationError` を呼ぶ。見た目は既存の赤系に合わせ、文字は `bg-red-50` の上で読める濃さ（`text-red-700`、コントラスト比 AA）にする。× ボタンはタップしやすいよう `p-2` の余白を取る。

## Risks / Trade-offs

- [一覧の読み込み中・取得失敗中に起きた変更の失敗は見えない] → 帯は一覧の枝にしか描かないが、`GroupSwitcher` は header にあるので、読み込み中や取得失敗中でもグループ名の変更・作成はできる。その失敗はその場では見えない（`mutationError` は残るので、取得が回復して一覧が出たときに帯が出る）。起きる頻度が低く、失敗してもグループ名が元のまま残るだけで実害が小さいので受け入れる
- [グループを切り替える前に始めた変更が、切り替え後に失敗すると帯が出る] → `effectiveGroupId` が変わったときに `mutationError` を null に戻すが、その後に届いた前のグループの失敗は帯に出る。まれで、文言から何が失敗したかは分かるので今回は扱わない
- [古い一覧の表示中に変更が成功し、そのあとの全件の取り直しが失敗すると「失敗しました」と出る] → 変更自体は成功しているのに失敗の帯が出る。古い一覧の表示中に限られ、まれなので今回は扱わない
- [同じ文言の失敗が続いても、`role="alert"` の内容が変わらないため読み上げ直されない] → 帯は出たままなので目では分かる。今回は扱わない
- [`handleRenameGroup` / `handleCreateNewGroup` は `GroupSwitcher` から呼ばれ、失敗しても例外を投げない今の形を保つ] → 帯で伝わる。`GroupSwitcher` の動きは変えない
