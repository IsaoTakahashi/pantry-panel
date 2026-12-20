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
`loading` や取得失敗の表示のときは一覧がないので、帯も出さない。帯は `role="alert"` の要素で、× ボタン（`aria-label="エラーを閉じる"`）が `dismissMutationError` を呼ぶ。見た目は既存の赤系（`text-red-600` 相当）に合わせる。

## Risks / Trade-offs

- [一覧の取得に失敗している間に起きた変更の失敗は見えない] → 取得失敗の画面では変更の操作自体ができないため、実害はない
- [`handleRenameGroup` / `handleCreateNewGroup` は `GroupSwitcher` から呼ばれ、失敗しても例外を投げない今の形を保つ] → 帯で伝わる。`GroupSwitcher` の動きは変えない
