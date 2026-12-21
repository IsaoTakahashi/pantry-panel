## Context

- `parseCORSAllowedOrigins(env)`: 空文字なら `["http://localhost:3000"]`。それ以外は `,` で分け、各要素を `strings.TrimSpace` し、空になった要素を捨てる。残りが 0 個なら既定値を返す。要素の中の空白（`http://a .com`）はそのまま残る
- `compileOriginMatcher(patterns)`: パターンを `strings.ToLower` する。`*` を含まなければ完全一致の規則、含めば `regexp.QuoteMeta` してから `\*` を `[^.]*` に置き換え、`^...$` で固定した正規表現にする。照合時は origin も `ToLower` する
- 実装から読み取れる、Issue の文面より細かい挙動
  - `[^.]*` は空文字にも一致する（`https://app-*.vercel.app` は `https://app-.vercel.app` を通す）。また `.` 以外なら `/`・`:`・`@` にも一致する。`*` の後ろに `.` を含む固定部分があれば、そこで位置が決まるので許可しすぎにはならない。ただし `*` が最後のラベルにあるパターン（例: `https://app.vercel-*`）では、`*` が `:` も吸うため任意のポートを通す。本番のパターン（`https://pantry-panel-*-rictons-projects.vercel.app`）はこの形ではないので、仕様としては扱わず、生成器からも除く（Decisions 3.）
  - `ToLower` は Unicode の小文字化なので、ASCII 以外の文字（例: ケルビン記号 U+212A は `k` になる）で別の文字列どうしが一致しうる。ブラウザが送る `Origin` は ASCII（punycode）なので、生成器は ASCII に限る
- 既存の例ベースのテスト `TestParseCORSAllowedOrigins` / `TestCompileOriginMatcher`（`backend/main_test.go`）は残す

## Goals / Non-Goals

**Goals:**
- rapid を導入し、`go test ./...`（CI の backend job）で動かす
- ワイルドカード・完全一致・スキーム／ポート・特殊文字・パースのプロパティを、狙った入力が実際に生成されていることを確かめたうえで検証する

**Non-Goals:**
- Echo の CORS middleware（`newCORSMiddleware`）やヘッダの組み立ての検証。照合結果を返すだけの薄い層で、既存のテストで押さえている
- ASCII 以外の origin（IDN をデコードした形）の扱いの仕様化
- 他の Sub-Issue（#322・#324・#325）の対象

## Decisions

1. **rapid を `rapid.Check(t, func(t *rapid.T) {...})` で直接使う**
   - バージョン: `pgregory.net/rapid` v1.3.0（2026-12-22 時点の最新安定版）。`go get pgregory.net/rapid@v1.3.0` で追加する
   - 試行回数は既定（100）のままにし、CI で `-rapid.checks` を変えない。失敗時に rapid が `testdata/rapid/` に保存する失敗例はコミットせず、見つかった反例は例ベースのテストとして `main_test.go` に固定する
2. **テストは別ファイル `backend/main_property_test.go` に置く**（package `main`。非公開関数をそのまま呼ぶ）。frontend の `*.property.test.ts` と揃える
3. **生成器は現実の origin の形に合わせる**
   - スキーム: `http` / `https`。ホスト: ASCII の英数字と `-` のラベルを `.` でつないだもの。ポート: なし、または 1〜65535
   - ワイルドカードのパターンは、`*` の後ろ（suffix）に `.` を 1 個以上含むものに限る（`*` を最後のラベルに置かない。Context 参照）
   - ワイルドカードの検証では、`*` の位置に入れる文字列を 2 種類作る。1 つは `.` を含まない任意の ASCII 印字可能文字列（空文字を含む）、もう 1 つはそれに `.` を 1 個以上差し込んだもの
   - 特殊文字の検証では、必ず `*` を含むパターン（正規表現の経路）を使い、その固定部分に正規表現の特殊文字を混ぜる。完全一致の経路は正規表現を通らないので、`*` のないパターンだけでは `QuoteMeta` のミューテーションを検出できない。origin 側は、同じ位置の特殊文字を、その特殊文字が正規表現として解釈されたなら一致する文字列（例: `a+` に対して `aa`、`.` に対して `x`）に置き換えたものを作る。これが通らないことを確かめる
4. **期待値は、実装を写さずに独立に書ける形で決める**
   - 完全一致: 「`strings.EqualFold` 相当（ASCII）で等しいときだけ true」。生成器が ASCII なので `strings.EqualFold` を比較の基準にしてよい
   - ワイルドカード: パターンを `prefix + "*" + suffix`（prefix / suffix は `*` を含まない）の形に限り、「origin が prefix で始まり suffix で終わり、間の部分が `.` を含まないときだけ true」を基準にする。`*` が 2 個以上あるパターンは本番で使っていないので対象外とする
   - パース: 「元の要素の並びを、任意の空白・空要素と一緒に `,` で連結した文字列」を入力にして、元の並びに戻ることを確かめる
5. **狙った入力が生成されていることを確かめる**
   rapid には fast-check の `fc.sample` に当たる API がないので、プロパティの中で分類ごとの件数を数え、`rapid.Check` のあとで各分類が 1 件以上あることを `t.Fatalf` で判定する（例: 一致する／しない、ポートあり／なし、空文字の `*`）
6. **プロパティが実際に効くことを確かめる**
   `main.go` を一時的に壊し、該当するプロパティが失敗すること（と、落ちないはずのものが通ること）を確認してから元に戻す。この一時的な変更はコミットしない。ミューテーションの一覧と期待は proposal.md の「テストの有効性確認」の表を正とする。主なものは次のとおり
   - `[^.]*` を `.*` にする
   - `QuoteMeta` を外し、`*` だけを `[^.]*` に置き換える（単に外すと `\*` の置き換えも効かなくなり、特殊文字ではなくワイルドカードのプロパティが先に落ちて区別できない）
   - `^` だけを外す／`$` だけを外す（別々に確かめる）
   - origin の `ToLower` を外す／pattern の `ToLower` を外す
   - 完全一致を `HasPrefix` にする、最初の規則だけを見る
   - `TrimSpace` を外す、`t != ""` を外す、`len(out) == 0` の分岐を外す

## Risks / Trade-offs

- [期待値の基準が実装と同じ誤りを持つ] → 基準は正規表現を使わず、`HasPrefix` / `HasSuffix` / `strings.Contains` で書く
- [ランダム性で CI が不安定になる] → 失敗時は rapid が seed と縮小済みの反例を出すので、例ベースのテストに固定する
- [rapid の更新で API が変わる] → 使うのは `rapid.Check`・`rapid.StringMatching`・`rapid.SampledFrom`・`rapid.IntRange` などの基本的な API のみ
