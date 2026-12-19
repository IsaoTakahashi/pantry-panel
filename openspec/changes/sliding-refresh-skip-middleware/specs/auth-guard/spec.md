## MODIFIED Requirements

### Requirement: 認証済みかつグループ確定または推測できる場合に子要素をレンダーする
`AuthGuard` は、Supabase 認証が有効な環境で、`(session` が存在する、または `initialAuthenticated` が true かつ `loading` が true`)` であり、かつ `group`(確定グループ)または `initialGroupId`(SSRがcookieから読んで渡した値、またはcookie未設定時は `localStorage` にキャッシュされた値。Issue #182 以前は `speculativeGroupId` という名称だった)のいずれかが存在する場合、`loading` の完了を待たずに children をレンダーする SHALL。

`initialAuthenticated` は「サーバーがこのリクエストのセッション cookie から、期限内のアクセストークンを読み取れた」という一度きりの事実（署名は未検証。`ssr-session-auth` capability）であり、`loading` が `true` の間（＝クライアント側の `getSession()` がまだ解決していない間）のみ `session` の代わりとして扱う MUST。`loading` が `false` になった後は、たとえ `initialAuthenticated` が true のままでも `session` の実際の値のみを見る MUST——そうしないと、クライアント側で `session` が `null` に確定した後（別タブでの signOut、トークン失効等）も children を描画し続けてしまい、後述の受動的セッション喪失フォールバックが到達不能になる。

#### Scenario: セッションと確定グループがあれば即座にレンダーする
- **WHEN** `session` と `group` が両方存在する
- **THEN** `loading` の値に関わらず children がレンダーされる

#### Scenario: セッションと推測グループIDがあれば groups 確定前でもレンダーする
- **WHEN** `session` が存在し、`group` は未確定(`null`)だが `initialGroupId` が存在する
- **THEN** `loading` が `true` であっても children がレンダーされる

#### Scenario: SSRが認証済みと判定した場合、session未解決でも初回描画から children を表示する
- **WHEN** `initialAuthenticated` が true、`initialGroupId` が存在し、`session` はまだ `null`（クライアント側 `getSession()` 未解決）、`loading` が `true` である
- **THEN** children が即座にレンダーされる（`loading` の完了を待たない）

#### Scenario: loadingが解除された後は initialAuthenticated だけでは children を表示し続けない
- **WHEN** `initialAuthenticated` が true、`initialGroupId` が存在するが、`loading` が `false` になった後に `session` が `null` である（クライアント側が確定的に未ログインと判定した）
- **THEN** children はレンダーされず、後述の受動的セッション喪失フォールバックが表示される

#### Scenario: セッションはあるが推測グループIDも確定グループも無い場合は待機する
- **WHEN** `session` が存在し、`group` も `initialGroupId` も無い
- **AND** `loading` が `true` である
- **THEN** children はレンダーされず `null` を返す

### Requirement: 確定結果に基づいてのみリダイレクトする
`AuthGuard` は `loading` が `false` になった後の確定済み `group` の状態のみに基づいてリダイレクトを判断する SHALL。`initialGroupId`・`initialAuthenticated` の有無はリダイレクト判断に使用しない MUST。未ログイン時のサーバー側のリダイレクトは、`middleware` とルーティングのリダイレクト規則（`ssr-session-auth` capability）が担い、`AuthGuard` はこれを行わない MUST NOT。

#### Scenario: loading 完了後にグループが無ければ no-group へリダイレクトする
- **WHEN** `loading` が `false` になり `session` はあるが `group` が `null` である(推測グループIDの有無に関わらず)
- **THEN** `/no-group` へリダイレクトする

#### Scenario: loading 中は推測グループIDだけでリダイレクトしない
- **WHEN** `loading` が `true` である
- **THEN** `initialGroupId` の有無に関わらずリダイレクトは発生しない
