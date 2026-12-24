## Why

`frontend/src/middleware.ts` は、Supabase の `getClaims()` の結果を `classifySessionResult` で authenticated / unauthenticated / undetermined の 3 つに分類し、unauthenticated で保護ルートなら認証 cookie を期限切れにしてから `/login` へ redirect する。この分類を誤ると、一時的な障害で全員がログアウトされる（fail open の違反）、無効なセッションが通過する、`/login` と保護ルートの間でリダイレクトがループする（#260）、といった事故になる。既存のテスト（`middleware.test.ts`）は手で選んだエラーの例だけで、エラーの型の組み合わせや、`Error` でない値が throw・返却された場合を広くは試していない。また、`classifySessionResult` は export されておらず、単体では呼べない。プロパティベーステスト Epic（#316）の Issue #322 として、この関数を別モジュールに切り出し、fast-check でその性質を検証する。

## What Changes

- `classifySessionResult` と型 `SessionOutcome` を、`frontend/src/middleware.ts` から新しいモジュール `frontend/src/lib/sessionOutcome.ts` に移して export する。middleware はそれを import する。振る舞い（分類規則、ログ）は変えない
- `classifySessionResult` に対するプロパティベーステストを追加する（`frontend/src/lib/sessionOutcome.property.test.ts`）
  - 全域性: 任意の入力（session の有無 × `null` / `undefined` / auth-js の各エラー / `Error` / `Error` でない任意の値）に対して、必ず 3 つのどれかを返し、例外を投げない
  - fail open: session がなく、エラーが `AuthRetryableFetchError` / `AuthRefreshDiscardedError` なら、必ず undetermined
  - 認証済み: session があれば、エラーの有無・種類によらず必ず authenticated
  - 未認証の条件: unauthenticated になるのは、session がなく、エラーがない（`null` / `undefined`）か、エラーが上記 2 種以外のとき（確定的な判定）に限る
- middleware 全体のプロパティを追加する（`getClaims` を mock する既存の `middleware.test.ts` と同じ方法）
  - 保護ルートで unauthenticated になったときは、request にあったすべての認証 cookie を期限切れにしてから `/login` へ redirect する（#260 の再発防止）
  - undetermined（`getClaims` が throw した場合を含む）と authenticated では redirect しない
- #317 の TLA+ モデル（`tools/auth-session`）の実装対応を更新する
  - 新しいファイルを `covered.tsv` と `.github/workflows/formal.yml` の `paths` に足し、README の対応表の `classifySessionResult` の場所を直す
  - 分類規則は変えないので、モデルは直さず、`tools/tla/check.sh --rehash tools/auth-session` でハッシュを記録し直す
- テストの分類の前提は、モデルの README の「auth-js の挙動」の表（429 などの `AuthApiError` は未認証、通信エラーは判定不能）と揃える

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

（なし）

要件は `openspec/specs/ssr-session-auth/spec.md`（fail open は retryable なエラーと discard 系のレースに限る、確定的に無効なトークンは未ログイン扱い）と `openspec/specs/auth-session-model/spec.md` にある。関数の移動とテストの追加のみで振る舞いは変わらないため、`.openspec.yaml` に `skip_specs: true` を設定する。

## Impact

- `frontend/src/lib/sessionOutcome.ts`（新規。`middleware.ts` から移動）、`frontend/src/middleware.ts`（import に置き換え）
- `frontend/src/lib/sessionOutcome.property.test.ts`（新規）、middleware 全体のプロパティ（`frontend/src/middleware.property.test.ts`、新規）
- `tools/auth-session/covered.tsv`、`tools/auth-session/README.md`、`.github/workflows/formal.yml`
- 依存の追加なし。API・UI への影響なし

## ユーザーシナリオとテスト設計

### フロントエンドシナリオ

この change は関数の移動とテストの追加だけで、UI もプロダクションコードの振る舞いも変えない。以下のシナリオはすでに成り立っているはずの振る舞いで、それをプロパティとして押さえる。S-1〜S-4 の分類のプロパティは `frontend/src/lib/sessionOutcome.property.test.ts`、S-1・S-2・S-5・S-6 の middleware 全体のプロパティは `frontend/src/middleware.property.test.ts` に置く（Vitest + fast-check v5、`import * as fc from "fast-check"`）。1 つの観点に 1 つの `it` と 1 つの `fc.assert` を対応させる。まとめると、どのミューテーションでも同じ `it` が落ち、下の「落ちないはずのもの」を区別できないため。以下、分類の `it` を P-1〜P-6、middleware の `it` を M-1〜M-6 と呼ぶ。

**エラーの生成器とラベル（design.md 2.・3.）**

生成器は値と一緒にラベルを返す。期待値はラベルだけから求め、`isAuthRetryableFetchError` などの判定関数・`instanceof`・`name` の比較を期待値の計算に使わない。auth-js のクラスは `@supabase/supabase-js` から import する（実装と同じもの）。

| ラベル | 値 | 使う `it` |
|-------|----|----------|
| `none` | `null`、`undefined` | 全部 |
| `transient` | `new AuthRetryableFetchError(msg, status)`（status は 0、500〜504、520〜530 から。auth-js の `lib/fetch.js` が作る値）、`new AuthRefreshDiscardedError()` と `new AuthRefreshDiscardedError(msg)`（status 409） | 全部 |
| `definitive` | `new AuthApiError(msg, status, code)`（status は 400、401、403、404、422、429、500、502、503。code は `undefined` か任意の文字列）、`AuthInvalidJwtError`、`AuthSessionMissingError`、`AuthInvalidTokenResponseError`（500）、`AuthInvalidCredentialsError`、`AuthImplicitGrantRedirectError`（500）、`AuthPKCEGrantCodeExchangeError`、`AuthPKCECodeVerifierMissingError`、`AuthWeakPasswordError`、`new AuthError(msg, status)`、`new CustomAuthError(msg, name, status, code)`（name は下の 2 つの名前を除いた固定の一覧から）、`new AuthUnknownError(msg, originalError)`（originalError に `transient` の値を入れたものを含む）、`Error`・`TypeError`（`{ cause: transient の値 }` 付きを含む）、`Error` でない値（文字列、数値、`NaN`、真偽値、`bigint`、配列、`Symbol`、キーを `message`・`status`・`code` から選んだプレーンオブジェクト（値は文字列・数値・`undefined`）、`Object.create(null)` のオブジェクト） | 全部 |
| `foreignAuth` | プレーンオブジェクト `{ __isAuthError: true, name, message, status }`（name は `AuthRetryableFetchError` か `AuthRefreshDiscardedError`。status は同じ名前の実クラスと同じ範囲で、`AuthRetryableFetchError` は 0・5xx・52x、`AuthRefreshDiscardedError` は 409）。別のコピーの auth-js が作ったエラー（`instanceof` は偽になる）を表す | P-1、P-2、P-6 |
| `lookalike` | `name` だけを `AuthRetryableFetchError` / `AuthRefreshDiscardedError` にした `Error` とプレーンオブジェクト（`__isAuthError` を持たない）、`__isAuthError: false` を持つオブジェクト、`fc.anything()`（`withNullPrototype`・`withBigInt`・`withMap`・`withSet`・`withDate`・`withTypedArray`・`withSparseArray`・`withBoxedValues` を有効にする） | P-1、P-2 だけ |

- 「transient の名前」は `AuthRetryableFetchError` と `AuthRefreshDiscardedError` の 2 つ。`definitive` の値は、この名前を `name` に持たない。auth-js のクラスのインスタンスは印（`__isAuthError: true`）を持つが、それ以外の `definitive` の値（`Error`・`TypeError`、プレーンオブジェクト、プリミティブ）はキー `__isAuthError` を持たない（auth-js の判定は `'__isAuthError' in error` で、値が `false` でも一致するため、キーそのものを出さない）。`definitive` のプレーンオブジェクトの値は、文字列・数値・`undefined` に限る。`fc.anything()` は `definitive` に入れない
- **duck typing の扱い**: auth-js の判定は `__isAuthError` と `name` を見る。次の 2 つを分けて決める
  - 印（`__isAuthError: true`）と名前の両方を持つプレーンオブジェクトは fail open にすることをプロパティにする（P-6）。依存の重複などで auth-js が 2 つ読み込まれたとき、`instanceof` で判定すると一時的な障害で全員をログアウトさせるため、利用者から見える性質として押さえる
  - 名前だけが同じで印を持たない値（`lookalike`）の分類は固定しない。auth-js の内部の決め事で、どちらに分類しても spec に反しない。期待を書くと auth-js の実装の写しになる。全域性（P-1）と認証済み（P-2）にだけ使う
- 生成器は `fc.oneof` で各ラベル・各クラスを選び、`definitive` の中の 429・5xx・`originalError`/`cause` 付き・`Symbol`・null プロトタイプが分布確認の分類として現れるようにする。メッセージは短い任意の文字列にする
- `Symbol` は `fc.anything()` が作らないので、`definitive` に明示して入れる

**middleware の入力の生成器（M-1〜M-6 共通、design.md 5.）**

- モジュールは `beforeAll` で 1 回だけ import し、`createSupabaseServerClient` の下の `createServerClient` を `middleware.test.ts` と同じ方法で mock する。試行ごとに `getClaims` の mock を作り直し、`console.error` は spy で黙らせる（design.md 4.）
- パス（ラベル付き。期待値は `matchesPath` を使わずラベルから求める）
  - `protected`: `/`、`/invite`、`/no-group`、その配下（`/invite/abc`、`/no-group/a/b`）、末尾のスラッシュ（`/invite/`）、クエリ付き（`/?x=1`、`/invite?next=/login`）
  - `unprotected`: 紛らわしいもの（`/invitex`、`/no-groupx`、`/invite-a`、`/Invite`、`/loginx`、`/auth/callbackx`、`/stock-items/a`、`/foo`、`/foo?x=/invite`）
  - `excluded`: `/login`、`/login/x`、`/join`、`/join/abc`、`/auth/callback`、`/auth/clear-session`
  - `//` で始まるパスは作らない（URL として読むとホストになる）
- `getClaims` の結果（ラベル付き）: `{ data, error }` を resolve するか、値を throw する
  - `data` は `null` か `{ claims: { sub } }` のどちらか。`undefined` は作らない（auth-js は `getClaims` で `null` を返す）
  - `error` は上の `none`・`transient`・`definitive` から選ぶ（`foreignAuth`・`lookalike` は使わない）
  - throw する値は `Error`、`transient` の値、`Error` でない値（文字列、`undefined`、`Symbol`）
  - 期待する判定: `data` があれば `authenticated`。`data` が `null` で `none` か `definitive` なら `unauthenticated`、`transient` なら `undetermined`。throw なら `undetermined`
- request の cookie: 名前が一意な 0〜6 個。値は英数字と `-`・`_`・`.` からなる空でない文字列（`;`・`=`・`,`・空白を含まない）
  - `auth`: `sb-<ref>-auth-token`、`sb-<ref>-auth-token.0`・`.1`・`.2`（チャンク分割）。ref は小文字英数字と `-` からなる 1〜12 文字で、1 つの request に 2 種類の ref が混ざることもある
  - `other`: `theme`、`sb-access-token`（既存の S-7 の名前）、`sb-<ref>-auth-token-code-verifier`、`sb-<ref>-auth-tokenx`、`sb-<ref>-auth-token.x`、`sb--auth-token`
  - ラベルは名前を作ったテンプレートで決め、`AUTH_TOKEN_COOKIE_PATTERN` を期待値の計算に使わない
- `setAll` の呼び出し: `getClaims` の mock の中で、resolve・throw の前に 0〜2 回呼ぶ。各回 0〜3 個の cookie を渡す。名前は、request にある `auth` の名前、request にない `auth` の名前、`other` の名前から選び、2 回の呼び出しで同じ名前に別の値を書くこともある。値は「生きた値」（空でない値、`{ path: "/" }`）か「削除」（空文字、`{ path: "/", maxAge: 0 }`）。headers は `{ "Cache-Control": "private, no-cache, no-store, must-revalidate, max-age=0" }`
- 期待する Set-Cookie: 名前ごとに `setAll` で最後に書いた値（`pendingCookies` の後勝ち）。redirect する場合は、そのうえで「失効させるべき名前」= request にあった `auth` の名前 ∪ `setAll` で書いた `auth` の名前、のすべてが空の値・`maxAge: 0` になる。`setAll` は `request.cookies` にも書き込むため、後者も失効の対象になる

#### サマリ
| # | シナリオ | 環境 | スコープ |
|---|---------|------|---------|
| S-1 | Supabase の一時的な障害やリフレッシュの競合では、ログアウトされずにページが表示される（fail open） | - | Unit |
| S-2 | 有効なセッションがあれば、付随するエラーによらずページが表示される | - | Unit |
| S-3 | セッションがない、または確定的に無効なときは、未ログインと判定される | - | Unit |
| S-4 | セッションの取得結果がどんな値でも、判定は 3 つのどれかになり、例外で落ちない | - | Unit |
| S-5 | 保護ルートで未ログインと判定されたら、認証 cookie をすべて失効させてから `/login` へ送られる（#260 の再発防止） | - | Unit |
| S-6 | 保護ルート以外では未ログインでも redirect されず、除外パスではセッションを確かめない | - | Unit |

#### S-1: 一時的な障害ではログアウトされない
**Given:** ログイン中の利用者が保護ルートを開く。Supabase Auth が落ちている（`AuthRetryableFetchError`）、別タブの同時ログアウトでリフレッシュ結果が破棄された（`AuthRefreshDiscardedError`）、または `getClaims` が例外を投げた
**When:**  middleware が `getClaims` の結果を `classifySessionResult` で分類する
**Then:**  判定は undetermined で、`/login` へ redirect せず、認証 cookie も消さない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **P-3 fail open**: `hasSession` が false、エラーが `transient` なら、必ず `undetermined` | status によらない（0・5xx・52x・409）ことを含む |
| Frontend Unit | **P-6 別のコピーの auth-js**: `hasSession` が false、エラーが `foreignAuth` なら、必ず `undetermined` | 上の「duck typing の扱い」。`instanceof` での判定を検出する |
| Frontend Unit | **M-1 middleware の fail open**: 期待する判定が `undetermined`（`transient` を resolve、または throw）で、パスが `protected` なら、status 200・`location` なし。Set-Cookie は「期待する Set-Cookie」と一致する（request の認証 cookie は `setAll` が書いていない限り Set-Cookie に現れない） | — |
| Frontend Unit（既存） | Retryable・RefreshDiscarded の resolve、throw の各 1 例（`middleware.test.ts`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。一時的なエラーを本物の環境で起こすには、Supabase Auth を落とすか、リフレッシュと別タブのログアウトを競合させる必要があり、E2E では狙って再現できない。分類は値を受け取って値を返す関数で、middleware も `NextRequest` を渡して `NextResponse` を受け取るだけなので、Unit で本物の `NextResponse` の Set-Cookie と status を直接見られる。この change は振る舞いを変えない。

---

#### S-2: 有効なセッションがあれば通す
**Given:** 有効なアクセストークンの cookie を持つ利用者が保護ルートを開く。`getClaims` は claims を返し、エラーが付くこともある
**When:**  middleware が分類する
**Then:**  判定は authenticated で、redirect しない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **P-2 認証済み**: `hasSession` が true なら、エラーが何であっても（全ラベル）必ず `authenticated` | Issue の「未認証になるのは確定的な判定ができたときだけ」のうち、session がある側。`lookalike` もここで使う |
| Frontend Unit | **M-2 middleware の認証済み**: `data` があり（エラーは任意のラベル）、パスが `protected` なら、status 200・`location` なし。Set-Cookie は「期待する Set-Cookie」と一致する | — |
| Frontend Unit（既存） | 有効なセッション・S-7 のリフレッシュ（`middleware.test.ts`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。ログイン済みで保護ルートが表示されることは、既存の `frontend/e2e/auth.spec.ts` の S-6（`/invite` が表示される）と `ssr-stock-items.spec.ts` の S-1（`/invite` で middleware が動き、Server-Timing に `claims` が付く）が本物のブラウザで確かめている。claims とエラーが同時に返る状態は本物の auth-js からは作れず、Unit でだけ試せる。

---

#### S-3: セッションがない、または確定的に無効なら未ログイン
**Given:** cookie を持たない利用者、または署名が不正・refresh token が無効・429 などの確定的なエラーになる cookie を持つ利用者
**When:**  middleware が分類する
**Then:**  判定は unauthenticated

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **P-4 エラーなし**: `hasSession` が false、エラーが `none`（`null`・`undefined`）なら、必ず `unauthenticated` | — |
| Frontend Unit | **P-5 確定的なエラー**: `hasSession` が false、エラーが `definitive` なら、必ず `unauthenticated` | spec「確定的に無効なトークンは fail open の対象外」（MUST NOT）。`AuthApiError` の 429・5xx も未認証（`tools/auth-session/README.md` の「auth-js の挙動」の表、モデルの「既知の穴 A」と同じ前提）。`AuthUnknownError` の `originalError` や `Error` の `cause` に一時的なエラーが入っていても、返ってきたエラーの種類で決める |
| Frontend Unit（既存） | `AuthInvalidJwtError` の 1 例（`middleware.test.ts`） | 例ベースのテストは残す |

P-2〜P-5 と P-3 で、Issue の「unauthenticated になるのは確定的な判定ができたときだけ」を両方向から押さえる（session がある、または一時的なエラーなら unauthenticated にならない。session がなく、エラーなしか確定的なエラーなら必ず unauthenticated）。

**E2E判定:** No
**理由:** Q1 で No。エラーの種類ごとの分類は値の対応表で、E2E では 429 や各エラークラスを狙って作れない。未ログインで `/login` に着地することは、既存の `auth.spec.ts` の S-4（cookie なし）と `ssr-stock-items.spec.ts` の S-5（署名が不正なトークン）が確かめている（どちらも middleware を通らない `/stock-items` の経路）。

---

#### S-4: どんな値でも 3 つのどれかになり、例外で落ちない
**Given:** `getClaims` が予期しない値（`Error` でない値、`Symbol`、null プロトタイプのオブジェクト、auth-js のエラーに似た値）をエラーとして返す
**When:**  `classifySessionResult(hasSession, error)` を呼ぶ
**Then:**  例外を投げず、`authenticated`・`unauthenticated`・`undetermined` のどれかを返す

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **P-1 全域性**: `hasSession` は真偽値、エラーは全ラベル（`fc.anything()` を含む）で、呼び出しが例外を投げず、戻り値が 3 つの文字列のどれかに等しい | 戻り値の集合は配列リテラルで書く（`SessionOutcome` 型から作らない） |

**E2E判定:** No
**理由:** Q1 で No。予期しない値を本物の auth-js から返させる方法はない。関数に直接渡すしかない。

---

#### S-5: 保護ルートで未ログインなら、認証 cookie をすべて失効させて `/login` へ
**Given:** 期限切れ・無効な認証 cookie（単体またはチャンク分割、別の project ref のものが混ざることもある）と、認証と関係ない cookie を持つ利用者が保護ルートを開く。auth-js がリフレッシュ中に `setAll` で cookie を書き換えることがある
**When:**  middleware が unauthenticated と判定する
**Then:**  `/login` へ 307 で redirect し、ブラウザに生きた認証 cookie が残らない。認証と関係ない cookie は消さず、`setAll` で書かれた cookie は redirect のレスポンスに引き継ぐ

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **M-3 失効と redirect**: 期待する判定が `unauthenticated`、パスが `protected` なら、status 307、`location` が `https://example.com/login`。「失効させるべき名前」のそれぞれについて、レスポンスの cookie の値が空文字で `maxAge` が 0 | `setAll` が `auth` の名前に生きた値を書いた入力を含めることで、写す順序の誤り（失効のあとに写すと `setAll` の生きた値で上書きされる）を検出する |
| Frontend Unit | **M-4 認証以外の cookie**: M-3 と同じ入力で、request にあった `other` の cookie は（`setAll` が書いていない限り）Set-Cookie に現れず、`setAll` で書いた `other` の cookie は最後に書いた値のまま現れる | すべての cookie を消す誤り、パターンの `$` の欠落、写すループの欠落を検出する。status は見ない（M-3 が受け持つ） |
| Frontend Unit（既存） | S-9 の単体・チャンク分割の 4 例（`middleware.test.ts`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。#260 のループは「redirect のレスポンスに認証 cookie の失効が載らない」ことが原因で、Set-Cookie は Unit で本物の `NextResponse` から直接読める。E2E で同じ状態を作るには、`setAll` が生きた値を書きながら未認証になる状況（auth-js の内部の競合）を起こす必要があり、狙って再現できない。middleware を経由した保護ルートから `/login` への redirect をブラウザで見る既存の E2E はないが、この change は振る舞いを変えず、ループそのものは #317 のモデル（`Incident260` の設定）が検査している。

---

#### S-6: 保護ルート以外では redirect しない、除外パスでは確かめない
**Given:** 未ログインの利用者が保護ルート以外（紛らわしい名前のパスを含む）を開く。または誰かが除外パス（`/login`、`/join`、`/auth/callback`、`/auth/clear-session` とその配下）を開く
**When:**  middleware が動く
**Then:**  保護ルート以外では redirect しない。除外パスでは `getClaims` を呼ばない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Frontend Unit | **M-5 保護ルート以外**: 期待する判定が `unauthenticated`、パスが `unprotected` なら、status 200・`location` なし。Set-Cookie は「期待する Set-Cookie」と一致する（認証 cookie を失効させない） | `/invitex` のように保護ルートを前方一致で含むパス、大文字の `/Invite`、クエリに保護ルートを含むパス |
| Frontend Unit | **M-6 除外パス**: パスが `excluded` なら、`getClaims` の mock が 1 度も呼ばれず、status 200・`location` なし・Set-Cookie なし | `getClaims` の mock は任意の結果を返すように生成しておく |
| Frontend Unit（既存） | 非保護ルート・`/login`・`/auth/clear-session` の各 1 例（`middleware.test.ts`）、matcher（`middleware.matcher.test.ts`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。パスの判定は文字列の比較で、紛らわしいパスを E2E で並べても、Unit で試せる以上のことは確かめられない。matcher（`/stock-items` を通さない）は `middleware.matcher.test.ts` と `ssr-stock-items.spec.ts` の S-1 が確かめていて、この change の対象外。

---

#### テストの有効性確認（全シナリオ共通）

プロパティが緑であることだけでは、生成器が狙った分岐を通っていない、あるいは実装が壊れても気づかない、という可能性を排除できない。そこで次の 2 点を確認する。

| 確認 | 方法 | 合格の条件 |
|-----|------|-----------|
| **生成器が狙ったケースを実際に生成していること** | 各プロパティの生成器から `await fc.sample(arb, { numRuns: 500, seed: 固定値 })` で取り出し、下表の分類ごとの件数を数えて `expect` で判定する（design.md 7.）。分類は生成器が付けたラベル（エラーのクラス・status、パスの種類、cookie のテンプレート、`setAll` の書き込みの種類）で判定し、実装の出力や判定関数では判定しない（`specs/testing-decision-log.md` 2026-11-11 の基準 1）。実装時に各分類の件数を実測し、最小の件数をコメントに書く（同 基準 3） | 下表の分類がそれぞれ 1 件以上ある。判定を書いたら、その分類を出さないように生成器を一時的に変えて（例: `setAll` の値を常に削除にする、ref を 1 種類にする、`AuthApiError` の status から 429 を外す）判定が落ちることを確かめてから、生成器を戻す（同 基準 2、tasks.md 2.3） |
| **ミューテーション（実装を一時的に壊すとプロパティが落ちること）** | `frontend/src/lib/sessionOutcome.ts`・`frontend/src/middleware.ts`・`frontend/src/lib/authCookie.ts` を下表のように 1 つずつ書き換え、`npx vitest run src/lib/sessionOutcome.property.test.ts src/middleware.property.test.ts` で該当の `it` が落ちることを確かめてから元に戻す。書き換えはコミットしない。結果は PR に記載する（design.md 8.、tasks.md 4.1） | 下表の「落ちるべきプロパティ」がすべて落ち、「落ちないはずのもの」が通る。「落ちる」は、該当の `it` が失敗として報告されることを指す。unhandled rejection などの形で実行全体にだけ報告され、`it` が緑のままのものは合格としない |

分布確認の分類（いずれも 1 件以上）:

| `it` | 分類 | 固有の条件（似た別の理由で合格しないための条件） |
|-----|------|------------------------------------------|
| P-1 | ラベルごと | `none`・`transient`・`definitive`・`foreignAuth`・`lookalike` のそれぞれで、`hasSession` が true のものと false のもの |
| P-1 | 文字列にできない値 | `Symbol`、null プロトタイプのオブジェクト（テンプレートリテラルに入れると例外になる値）で、`hasSession` が false のもの |
| P-2 | エラー付きの session | `hasSession` が true で、エラーが `transient` のもの、`definitive` のもの、`foreignAuth` のもの、`none` のもの |
| P-3 | 2 種類の一時的エラー | `AuthRetryableFetchError` のもの、`AuthRefreshDiscardedError` のもの |
| P-3 | status が 5xx でない | `AuthRetryableFetchError` の status が 0 のもの、`AuthRefreshDiscardedError`（409） |
| P-4 | エラーなしの 2 種 | `null` のもの、`undefined` のもの |
| P-5 | 確定的な `AuthApiError` | `AuthApiError` の status が 429 のもの、5xx のもの、4xx（429 以外）のもの |
| P-5 | 一時的エラーを包んだもの | `originalError` が `transient` の `AuthUnknownError`、`cause` が `transient` の `Error` |
| P-5 | `Error` でない値 | `Symbol`、null プロトタイプのオブジェクト、配列、プリミティブのそれぞれ |
| P-5 | status が 5xx の auth-js のエラー | `AuthApiError` 以外で status が 500 のもの（`AuthInvalidTokenResponseError` など） |
| P-6 | 2 つの名前 | name が `AuthRetryableFetchError` のもの、`AuthRefreshDiscardedError` のもの |
| M-1 | 判定不能の 3 経路 | `AuthRetryableFetchError` を resolve、`AuthRefreshDiscardedError` を resolve、throw のそれぞれで、パスが `protected` |
| M-1・M-2 | 失効されうる状況 | request に `auth` の cookie があり、`setAll` がその名前に書いていないもの（誤って redirect したら失効が見える） |
| M-2 | エラー付きの claims | `data` があり、エラーが `definitive` のもの、`transient` のもの |
| M-3 | パスの種類 | `/` 完全一致（クエリ付きを含む）、`/invite`、`/no-group`、配下、末尾のスラッシュのそれぞれ |
| M-3 | 未認証の理由 | `data` が `null` で、エラーが `null` のもの、`undefined` のもの、`AuthApiError` のもの（うち 429）、`AuthApiError` 以外の `definitive` のもの |
| M-3 | `setAll` が書いていない認証 cookie | request に `auth` の cookie があり、`setAll` がその名前に書いていないもの（`setAll` の削除が失効のループの欠落を隠さないこと） |
| M-3 | チャンク分割 | request に `.0`・`.1` などチャンク分割の `auth` cookie が 2 個以上あるもの、ref が 2 種類あるもの |
| M-3 | 順序の誤りが見える | `setAll` が、request にある `auth` の名前に生きた値を書いたもの。request にない `auth` の名前に生きた値を書いたもの（それぞれ、その名前への最後の書き込みが生きた値） |
| M-4 | 消してはいけない cookie | request に `other` の cookie があり、`setAll` がその名前に書いていないもの。テンプレートごと（`-code-verifier`、`-auth-tokenx`、`.x`、`sb--auth-token`、`sb-access-token`、`theme`） |
| M-4 | 引き継ぐべき cookie | `setAll` が `other` の名前に生きた値を書いたもの。2 回の呼び出しで同じ名前に別の値を書いたもの |
| M-5 | 紛らわしいパス | `/invitex`・`/no-groupx`・`/invite-a`（前方一致の罠）、`/Invite`、`/loginx`、`/foo?x=/invite` のそれぞれで、request に `auth` の cookie があるもの |
| M-6 | 除外パスの種類 | 6 つの除外パスのそれぞれ、配下（`/login/x`、`/join/abc`） |

ミューテーション:

「落ちないはずのもの」には、書き換えた式を通らないか、通っても結果が変わらないことがコードから確実に言えるものだけを挙げる。分類だけを変えるミューテーション（1〜11）は、P の `it` のうち `hasSession` が false の入力だけを使うもの（P-3〜P-6）と true の入力だけを使うもの（P-2）を分けて書く。middleware の書き換え（12〜21）は `classifySessionResult` を通らないか結果を変えないので、P-1〜P-6 はどれも落ちない（表では省く）。M の `it` は `getClaims` の結果のラベルで入力が分かれているので、判定を変えるミューテーションでは、そのラベルを使わない `it` は落ちない。

| # | ミューテーション | 落ちるべきプロパティ | 落ちないはずのもの（区別できていることの確認） |
|---|----------------|-------------------|------------------------------------------|
| 1 | fail open に `AuthApiError` を含める（`\|\| isAuthApiError(error)`） | P-5、M-3（`AuthApiError` のもの） | P-1・P-2・P-3・P-4・P-6、M-1・M-2・M-4・M-5・M-6 |
| 2 | fail open から `isAuthRefreshDiscardedError` を外す | P-3・P-6（`AuthRefreshDiscardedError` のもの）、M-1 | P-1・P-2・P-4・P-5、M-2・M-3・M-4・M-5・M-6 |
| 3 | `hasSession` より先にエラーを見る（transient の判定とエラーありの判定を `if (hasSession)` の前に移す） | P-2、M-2 | P-1・P-3・P-4・P-5・P-6、M-1・M-3・M-4・M-5・M-6 |
| 4 | `undefined` を確定的エラー扱いにする（`error === null` のときだけ早期に `unauthenticated` を返す） | なし（等価。`undefined` は判定関数に一致せず、最後の `return "unauthenticated"` に落ちる。違いは `console.error` が出ることだけで、ログはプロパティにしない、design.md 4.） | P-1〜P-6、M-1〜M-6 のすべて |
| 5 | `undefined` を判定不能にする（`if (error === undefined) return "undetermined"`） | P-4、M-3（エラーが `undefined` のもの） | P-1・P-2・P-3・P-5・P-6、M-1・M-2・M-4・M-5・M-6 |
| 6 | すべてのエラーを fail open にする（最後の `return` を `"undetermined"` に） | P-5、M-3（`definitive` のもの） | P-1・P-2・P-3・P-4・P-6、M-1・M-2・M-4・M-5・M-6 |
| 7 | 一時的なエラーも未認証にする（transient の分岐で `"unauthenticated"` を返す） | P-3・P-6、M-1（resolve のもの） | P-1・P-2・P-4・P-5、M-2・M-3・M-4・M-5・M-6 |
| 8 | 判定を `instanceof AuthRetryableFetchError \|\| instanceof AuthRefreshDiscardedError` にする | P-6 | P-1〜P-5、M-1〜M-6（テストと実装が同じ `@supabase/supabase-js` のクラスを使うので、`transient` の値には `instanceof` が真になる） |
| 9 | 判定を `name` だけにする（`(error as { name?: unknown }).name === "AuthRetryableFetchError" \|\| ...`） | なし（`name` が transient の名前で印を持たない値は `lookalike` にだけあり、`lookalike` は P-1・P-2 でしか使わない。P-1 の値は getter を持たないので `name` の読み出しで例外にならない） | P-1〜P-6、M-1〜M-6 のすべて |
| 10 | 判定を status にする（`status === 0 \|\| status >= 500` なら `"undetermined"`） | P-3（`AuthRefreshDiscardedError` の 409）、P-5（5xx のもの）、P-6（`AuthRefreshDiscardedError` の名前のもの） | P-2・P-4（P-1 は `lookalike` の値によっては `>=` の型変換で例外になりうるので挙げない） |
| 11 | 確定的な分岐のログをテンプレートリテラルにする（`` console.error(`...${error}`) ``） | P-1・P-5（`Symbol`・null プロトタイプのもの） | P-2・P-3・P-4・P-6 |
| 12 | 認証 cookie を失効させるループを消す | M-3 | M-1・M-2・M-4・M-5・M-6 |
| 13 | 写す順序を逆にする（失効のループを `response.cookies` を写すループの前に移す） | M-3（`setAll` が `auth` の名前に生きた値を書いたもの） | M-1・M-2・M-4・M-5・M-6 |
| 14 | `response.cookies` を写すループを消す | M-4（`setAll` で書いた `other` の cookie） | M-1・M-2・M-3（`setAll` は `request.cookies` にも書くので、`setAll` で書いた `auth` の名前も失効のループが拾う。空文字を書いた名前も `request.cookies.getAll()` に残ることは実測済み）・M-5・M-6 |
| 15 | request のすべての cookie を失効させる（`AUTH_TOKEN_COOKIE_PATTERN.test` を外す） | M-4（request の `other` の cookie） | M-1・M-2・M-3・M-5・M-6 |
| 16 | `AUTH_TOKEN_COOKIE_PATTERN` から `(\.\d+)?` を外す（`authCookie.ts`） | M-3（チャンク分割のもの） | M-1・M-2・M-4・M-5・M-6 |
| 17 | `AUTH_TOKEN_COOKIE_PATTERN` から `$` を外す（`authCookie.ts`） | M-4（`-code-verifier`・`-auth-tokenx`・`.x` のもの） | M-1・M-2・M-3・M-5・M-6 |
| 18 | `/` 以外の保護ルートの判定を前方一致にする（`p === "/" ? pathname === "/" : pathname.startsWith(p)`。除外パスの判定は変えない） | M-5（`/invitex`・`/no-groupx`・`/invite-a` のものだけ。`/foo`・`/Invite` などは落ちない） | M-1・M-2・M-3・M-4・M-6 |
| 19 | `PROTECTED_PATHS` から `/` を外す | M-3（`/` のもの） | M-1・M-2・M-4（redirect しなくても、通したレスポンスの Set-Cookie は「期待する Set-Cookie」と同じで、`other` の扱いは変わらない）・M-5・M-6 |
| 20 | `getClaims` が throw したら `"unauthenticated"` にする | M-1（throw のもの） | M-2・M-3・M-4・M-5・M-6 |
| 21 | `EXCLUDED_PATHS` から `/auth/clear-session` を外す | M-6 | M-1・M-2・M-3・M-4・M-5 |

1〜3・5〜7 で middleware 側の `it` が落ちるのは、M の生成器が P と同じエラーの生成器を使うため。10・11 は middleware 側の `it` も副次的に落ちうる（10 は M-1 の `AuthRefreshDiscardedError`・M-3 の 5xx、11 は M-3 の `Symbol`。11 は分類の中の例外が middleware の `catch` で `undetermined` になる）。どちらの欄にも挙げない。

**実行時間:** 分類のプロパティは純粋な関数の呼び出しで、既定の 100 試行（P-1 だけ 1000 試行。文字列にできない値で `hasSession` が false の入力は 500 件中の最小が 9 で、100 試行だと約 16% で 0 件になり、ミューテーション 11 を見逃すため）。middleware のプロパティも既定の 100 試行（ミューテーション 11 と 13 を 30 回ずつ実行して 30/30 検出）。middleware は 1 試行で `NextRequest` を 1 つ作って `middleware` を 1 回呼ぶだけで、モジュールの import は 1 回にする。分布確認の `fc.sample` は 500 件。2 ファイルとも数秒以内に収まる見込み（tasks.md 4.2）。失敗した場合は、fast-check が出力する seed と縮小済みの反例を例ベースのテストとして `middleware.test.ts` に固定する。

---

### バックエンドシナリオ

#### サマリ
バックエンドシナリオは無し。この change は frontend の関数の移動とテストの追加、TLA+ モデルの対応表の更新のみで、Go API・DB・API 契約に変更がない。middleware は Go API を呼ばない。
