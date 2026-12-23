## Why

`PATCH /api/stock-items/:id` は部分更新で、`imageUrl` だけは「キーがない（変更しない）」「`null`（NULL にする）」「文字列（その値にする）」の 3 つの状態を区別する。handler はこれを `json.RawMessage` と `parseImageURLPatch` で見分け、`repository.UpdateParams` に変換して repository に渡す（`backend/handler/stock_item.go`）。ここで区別を誤ると、画像を消したつもりが消えない、名前だけ変えたのに画像が消える、といったデータの取りこぼしや破壊になる。既存のテストは手で選んだ数例だけで、他のフィールドとの組み合わせ、JSON の書き方の揺れ（空白、キーの大文字小文字、キーの重複）、不正な型をほとんど試していない。プロパティベーステスト Epic（#316）の Issue #324 として、#323 で導入した rapid を使い、この変換を網羅的に検証する。

## What Changes

- `parseImageURLPatch` に対するプロパティベーステストを追加する
  - 3 状態の区別: 空（キーなし）→ 変更しない、`null` → NULL にする、JSON 文字列 → その文字列（エスケープを解いた値）にする
  - 不正な型: 数値・真偽値・オブジェクト・配列はエラーになり、panic しない
- PATCH handler を通したプロパティベーステストを追加する。repository は、受け取った `UpdateParams` を記録するだけの spy にする
  - 任意の PATCH ボディについて、repository に渡る `UpdateParams` が、ボディから独立に求めた期待値と一致する（`imageUrl` の 3 状態、`name` / `category` / `wantToBuy` の有無と値）
  - 他のフィールドとの独立: `imageUrl` 以外のフィールドや未知のキーを任意に組み合わせても、`imageUrl` の解釈は変わらない
  - `wantToBuy` は、ボディにある値がそのまま repository に渡る（`sorted_at` の更新は SQL の `CASE` が決めるため、handler の責務はこの受け渡しまで）
  - 不正な `imageUrl` は 400 になり、repository は呼ばれない
- プロダクションコードの振る舞いは変えない。テストで不具合が見つかった場合のみ修正し、その時点で spec を追加する

Issue に挙がっている「部分更新の冪等性」と「`sorted_at` は `wantToBuy` が true のときだけ更新される」は、どちらも SQL（`stock_item_pg.go` の `UPDATE`）が決める性質で、repository を fake にした handler のテストでは fake を検査するだけになる。ユーザーとの合意（2026-12-22）により、この change では「handler が `wantToBuy` をそのまま渡す」性質に置き換え、SQL の性質は対象外とする。

## Capabilities

### New Capabilities

（なし）

### Modified Capabilities

（なし）

要件は `openspec/specs/stock-items-api/spec.md` の「Update stock item」にある。テストの追加のみで spec レベルの振る舞いは変わらないため、`.openspec.yaml` に `skip_specs: true` を設定する。

なお、同じ要件は「PATCH で `sourceUrl` を更新できる」としているが、現在の handler も SQL も `sourceUrl` を扱っていない（`UpdateParams.SourceURL` はどこからも設定されない）。これは既存の食い違いで、この change の対象外とする。プロパティでもこの挙動を固定しない（ボディに `sourceUrl` を入れない）。

## Impact

- `backend/handler/stock_item_property_test.go`（新規）
- 依存の追加なし（rapid は #323 で導入済み）
- プロダクションコード・API・UI への影響なし。E2E の対象外

## ユーザーシナリオとテスト設計

### フロントエンドシナリオ

#### サマリ
フロントエンドシナリオは無し。この change は backend のテストの追加のみで、UI・frontend のコード・API 契約を変えない。

---

### バックエンドシナリオ

この change はテストの追加のみで、プロダクションコードの振る舞いは変えない。以下のシナリオはすでに成り立っているはずの振る舞いで、それを `parseImageURLPatch` と PATCH handler（`StockItemHandler.Update`）のプロパティとして押さえる。テストはすべて `backend/handler/stock_item_property_test.go`（package `handler`、`pgregory.net/rapid` v1.3.0、`rapid.Check(t, func(t *rapid.T) {...})`、試行回数は既定の 100）に置く。handler のテストは、既存の `setupRouterWithAuth` で作った Echo に `httptest` で `PATCH /api/stock-items/:id`（`Content-Type: application/json`）を送り、repository は `Update` の呼び出し回数と引数（id、groupID、`UpdateParams`）を記録する spy にする（design.md 4.）。

**モデルとボディの組み立て（B-2〜B-4 共通）**

- 各フィールドの状態を先に生成する（design.md 2.）。`name` / `category` は「なし／null／文字列」、`wantToBuy` は「なし／null／true／false」、`imageUrl` は「なし／null／文字列／不正な型」
- ボディは、モデルから作ったキーと値の組の並びを、生成器が選んだ順序で `{` `}` の中に `,` でつないだ文字列にする
  - キー名: 各フィールドの綴りを固定の候補から選ぶ（`imageUrl` / `ImageUrl` / `IMAGEURL` / `imageurl`、`name` / `Name` / `NAME`、`wantToBuy` / `WantToBuy` / `WANTTOBUY` など）。候補は ASCII の大文字小文字違いだけにする
  - 未知のキー: 4 つのフィールド名のどれとも `strings.EqualFold` で一致しないキーに限る。近い綴り（`image_url`、`imageUr`、`imageUrls`、`image`）を必ず候補に入れる。`sourceUrl` は入れない（proposal の「食い違い」）。値は任意の JSON の値（ネストを含む）
  - 重複: 同じフィールドのキーを 2 回以上置くことがある。期待値に使うのは並びの最後の組のモデルで、前の組は捨てられる値にする（design.md 3.）。捨てられる値は、`imageUrl` では任意の JSON の値（不正な型を含む）、`name` / `category` / `wantToBuy` では正しい型か `null` に限る（`{"name":1,"name":"x"}` は `encoding/json` がエラーを返して Bind の 400 になるため）
  - 空白: ボディの先頭・末尾、`{`・`:`・`,`・`}` の前後に、JSON の空白 4 種（` `、`\t`、`\n`、`\r`）を 0 個以上入れる。`\v`・`\f` は JSON の空白ではなく Bind がエラーになるので入れない（#323 の B-5 とは違う）
- 文字列の値: rapid の任意の文字列（正しい UTF-8 に限る。不正な UTF-8 は U+FFFD に置き換わって期待値とずれるため）に、`"`、`\`、制御文字（U+0000〜U+001F）、`<` `>` `&`、U+2028、空文字、文字列 `"null"` を混ぜたものを、テスト用エスケーパーでエスケープして置く（design.md 2.）。エスケーパーは文字ごとに、そのまま／短い形（`\"` `\\` `\/` `\b` `\f` `\n` `\r` `\t`）／`\uXXXX`（16 進の大小どちらも）／サロゲートペアを選ぶ
- 期待値はモデルから直接書く（design.md 3.）。`encoding/json` の `Unmarshal` / `Decoder` はテストのどこでも使わない。「最後の組」「どのフィールドのキーか」は、生成器が自分で選んだキーの種類のラベルから決め、ボディをデコードして求めない

**rapid.Check の分け方:** `imageUrl` の最後の状態（なし／null／文字列／不正な型）ごとに `rapid.Check` を分ける。1 つの Check にまとめると、どのミューテーションでも同じ Check が落ち、下の「落ちないはずのもの」を区別できないため（#323 の B-3 と同じ方針）。B-3 の観点は、B-2 の 3 つの Check（なし／null／文字列）の中で同時に判定する。

#### サマリ
| # | シナリオ | スコープ |
|---|---------|---------|
| B-1 | `parseImageURLPatch` は、長さ 0 を「変更しない」、`null` を「NULL にする」、JSON 文字列を「その値にする」と解釈し、それ以外の型はパニックせずにエラーを返す | Backend Unit |
| B-2 | PATCH のボディの `imageUrl` が、他のフィールド・未知のキー・キーの順序・空白・キー名の大文字小文字・重複キーによらず、3 状態のとおりに repository に渡る | Backend Unit |
| B-3 | PATCH のボディの `name` / `category` / `wantToBuy` は、ある値がそのまま、なしと `null` は「変更しない」として repository に渡る。`sourceUrl` は渡らない | Backend Unit |
| B-4 | 型が不正な `imageUrl` を含む PATCH は 400 `Invalid imageUrl` になり、repository は呼ばれない | Backend Unit |

#### B-1: `parseImageURLPatch` は 3 状態を区別し、不正な型はエラーにする
**Given:** `imageUrl` の値として handler から渡されうるバイト列（`json.RawMessage`）がある
**When:**  `parseImageURLPatch(raw)` を呼ぶ
**Then:**  長さ 0 なら `nil, nil`、`null` なら `&ImageURLUpdate{Value: nil}, nil`、JSON 文字列なら `Value` がエスケープを解いた元の文字列、数値・真偽値・オブジェクト・配列ならエラー。どの入力でもパニックしない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | **長さ 0**: `nil` と `json.RawMessage{}` の両方で、`(nil, nil)` を返す | handler ではキーがないとき `nil` が来る。`[]byte{}` は同じ長さ 0 の分岐を通ることの確認 |
| Backend Unit | **null**: `[]byte("null")` で、戻り値が nil でなく、`Value` が nil、エラーが nil | 前後に空白のある `null` は handler から来ないので作らない（design.md 5.） |
| Backend Unit | **文字列**: モデルの文字列 s をテスト用エスケーパーで JSON 文字列にしたバイト列で、`*Value == s`、エラーが nil | s に空文字と文字列 `"null"` を必ず含める（「`""` を NULL 扱いする」「`null` という文字列を NULL 扱いする」誤りの検出）。期待値は s そのもの |
| Backend Unit | **不正な型**: 整数・小数・指数表記・負数の数値、`true` / `false`、空と中身のあるオブジェクト、空と中身のある配列（`[null]`、`["x"]` を含む）で、戻り値が nil、エラーが nil でない | パニックは rapid が失敗として扱う |

**E2E判定:** No
**理由:** Q1 で No。バイト列を受け取って値を返す純粋な関数で、HTTP もブラウザもいらない。

---

#### B-2: `imageUrl` は 3 状態のとおりに repository に渡る
**Given:** ユーザーが在庫を 1 件持っている。PATCH のボディは、上記のモデルから組み立てたもの（最後の `imageUrl` の組が「なし」「null」「文字列」のいずれか）
**When:**  `PATCH /api/stock-items/:id` にそのボディを送る
**Then:**  200 を返し、repository の `Update` が 1 回だけ、パスの id と認証情報の groupID で呼ばれる。`UpdateParams.ImageURL` は、なし → nil、null → nil でなく `Value` が nil、文字列 s → `*Value == s`

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | **なし**: `imageUrl` のキーがどの綴りでも現れないボディで、`ImageURL == nil` | 近い綴りの未知のキー（`image_url` など）だけがあるボディ、`{}` だけのボディを含める |
| Backend Unit | **null**: 最後の `imageUrl` の組が `null` のボディで、`ImageURL != nil && ImageURL.Value == nil` | 前の組に文字列がある重複（`{"imageUrl":"a","IMAGEURL":null}`）を含める。「最初の値を使う」誤りや、前の値が残る誤りの検出 |
| Backend Unit | **文字列**: 最後の `imageUrl` の組が文字列 s のボディで、`ImageURL.Value != nil && *ImageURL.Value == s` | 前の組が `null` の重複、前の組が不正な型の重複（`{"imageUrl":1,"imageUrl":"c"}` は受理される）、s が空文字・文字列 `"null"`・エスケープが要る文字を含むものを含める |
| Backend Unit | **他のフィールドとの独立**: 上の 3 観点で、`name` / `category` / `wantToBuy` の状態・未知のキー・順序・空白・キー名の綴りを任意に組み合わせても、`ImageURL` の期待値はモデルの `imageUrl` の状態だけで決まる | 期待値の式に他のフィールドのモデルを入れない。これがそのまま独立性の判定になる |
| Backend Unit（既存） | 値の設定、明示的な null、キーなし（`TestUpdate` の `image_url_*`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。性質は「ボディのバイト列 → `UpdateParams`」の写像で、Echo と handler を `httptest` で通せば HTTP の層まで含めて確かめられる。E2E では repository に渡った `UpdateParams` を観察できず、DB の値から間接的にしか見えない。frontend の `JSON.stringify` は重複キー・大文字小文字の違うキー・不正な型を作れないので、この性質の大半はブラウザから作れない。画像の設定・解除の正常系は既存の `frontend/e2e/image-selection.spec.ts`（「画像を選択すると…」「画像を解除すると…」）が押さえている。

---

#### B-3: `name` / `category` / `wantToBuy` はそのまま repository に渡る
**Given:** B-2 と同じ（同じ Check の中で判定する）
**When:**  B-2 と同じ
**Then:**  `UpdateParams.Name` / `Category` は、最後の組が文字列 v → `*Name == v`、なし・`null` → nil。`WantToBuy` は、最後の組が true / false → その値、なし・`null` → nil。`SourceURL` は常に nil

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | **name / category**: `UpdateParams.Name` / `Category` がモデルの最後の状態と一致する | `name` と `category` がともに文字列で値が違うケースを分布確認で数える（取り違えの検出） |
| Backend Unit | **wantToBuy をそのまま渡す**: `UpdateParams.WantToBuy` がモデルの最後の状態と一致する（true → `&true`、false → `&false`、なし・null → nil） | Issue の「`sorted_at` は true のときだけ更新」は SQL の性質なので対象外（proposal の What Changes）。handler の責務は、true / false / 変更なしを区別して渡すところまで |
| Backend Unit | **重複の後の null は前の値を消す**: 前の組が文字列（`wantToBuy` は真偽値）で最後の組が `null` のとき nil | `*string` / `*bool` では `null` が「変更しない」と同じになる（design.md Context）。最初の値を使う誤りの検出 |
| Backend Unit | **sourceUrl は渡らない**: `UpdateParams.SourceURL == nil` | ボディに `sourceUrl` を入れないので、現在の挙動を固定する観点ではない。`SourceURL` を誤って何かで埋める変更の検出 |
| Backend Unit（既存） | name・category・wantToBuy の更新、404 / 409 / 500（`TestUpdate`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。B-2 と同じ。`wantToBuy` の切り替えとそれに伴う並び順（`sorted_at`）は、既存の E2E と DB の振る舞いの範囲で、この change の handler の性質とは別。

---

#### B-4: 型が不正な `imageUrl` は 400 になり、repository は呼ばれない
**Given:** 最後の `imageUrl` の組が不正な型（数値・真偽値・オブジェクト・配列）のボディ。他のフィールドと揺れは B-2 と同じ生成器で作る
**When:**  `PATCH /api/stock-items/:id` にそのボディを送る
**Then:**  400 を返し、レスポンスの `message` が `Invalid imageUrl`。repository の `Update` は呼ばれない。パニックしない

| スコープ | 検証観点 | 備考 |
|---------|---------|------|
| Backend Unit | **400 と `Invalid imageUrl`**: ステータスが 400、レスポンスの `message` が `"Invalid imageUrl"` と一致する | 400 には Bind の失敗（`Invalid request body`）の経路もある。メッセージを判定しないと、生成器の誤りで Bind が失敗したボディでも合格してしまう（2026-11-11 の基準 1） |
| Backend Unit | **repository は呼ばれない**: spy の呼び出し回数が 0 | — |
| Backend Unit | **前に正しい値があっても最後が不正なら 400**: 前の組が文字列や `null` で、最後の組が不正な型 | B-2 の「前が不正な型で最後が文字列なら受理」と対になる |
| Backend Unit（既存） | 不正な imageUrl の 400（`TestUpdate`） | 例ベースのテストは残す |

**E2E判定:** No
**理由:** Q1 で No。frontend は `imageUrl` に文字列か `null` しか送らないので、不正な型のボディはブラウザからは作れない。handler の入出力で十分。

---

#### テストの有効性確認（全シナリオ共通）

| 確認 | 方法 | 合格の条件 |
|-----|------|-----------|
| **生成器が狙ったケースを実際に生成していること** | #323 と同じく、プロパティの中で分類ごとの件数を数え、`rapid.Check` のあとで各分類が 1 件以上あることを `t.Fatalf` で判定する（design.md 6.）。分類の条件は、狙った分岐に固有のものにする（`specs/testing-decision-log.md` 2026-11-11）。分類は、生成器が選んだラベル（フィールドの種類、綴りの候補、状態）から判定し、ボディをデコードして求めない。rapid の `SampledFrom` などの偏りは確かめていないので、実装時に各分類の件数を実測し、最小の件数をコメントに書く（2026-11-11 の基準 3） | 下表の分類がそれぞれ 1 件以上ある。判定を書いたら、その分類を出さないように生成器を一時的に変えて（例: 重複を作らない、綴りを `imageUrl` だけにする）判定が落ちることを確かめてから、生成器を戻す（2026-11-11 の基準 2） |
| **ミューテーション（実装を一時的に壊すとプロパティが落ちること）** | `backend/handler/stock_item.go` を下表のように 1 つずつ書き換え、`go test ./handler/...` で該当のプロパティが落ちることを確かめてから元に戻す。書き換えはコミットしない。結果は PR に記載する（design.md 7.） | 下表の「落ちるべきプロパティ」がすべて落ち、「落ちないはずのもの」が通る |

分布確認の分類（いずれも 1 件以上）:

| シナリオ | 分類 | 固有の条件（似た別の理由で合格しないための条件） |
|---------|------|------------------------------------------|
| B-1 | 長さ 0 / null | 分布確認の対象ではない。長さ 0（`nil` と `json.RawMessage{}`）と `null` は固定の入力で、表を使う通常のテスト（`TestParseImageURLPatchEmptyAndNull`）で確かめる |
| B-1 | 空文字・文字列 `"null"` | s == "" のもの、s == "null" のもの（どちらも文字列の分岐で、`Value` が nil でないことを期待する） |
| B-1 | エスケープが要る文字列 | s が `"`、`\`、制御文字のいずれかを含む |
| B-1 | エスケープの形 | エスケーパーが実際に `\/`、BMP 文字の `\uXXXX`、サロゲートペアを出した（エスケーパーが返す使用済みの形で数える）。raw に文字どおりの `null` が残るものも数える |
| B-1 | 不正な型の種類ごと | 数値、`true`/`false`、オブジェクト、配列（`null` を含む配列を含む）をそれぞれ数える |
| B-2 | なし・近い綴りだけ | `imageUrl` のどの綴りのキーもなく、近い綴りの未知のキーが 1 個以上ある |
| B-2 | なし・空のボディ | ボディの組が 0 個（`{}` に空白だけ） |
| B-2 | null・前に文字列がある重複 | 最後の `imageUrl` の組が null で、それより前の `imageUrl` の組（綴りを問わない）に文字列がある |
| B-2 | 文字列・前に null がある重複 | 最後の組が文字列で、それより前の組に `null` がある |
| B-2 | 文字列・前に不正な型がある重複 | 最後の組が文字列で、それより前の組に不正な型がある |
| B-2 | 正規でない綴りが最後 | 状態ごと（null／文字列）に、最後の `imageUrl` の組の綴りが `imageUrl` 以外 |
| B-2 | エスケープの形 | 最後の組が文字列で、エスケーパーが `\/`、BMP 文字の `\uXXXX`、サロゲートペアを実際に出した。raw に文字どおりの `null` が残るもの |
| B-2 | 空文字・文字列 `"null"` | 最後の組が文字列で、s == "" のもの、s == "null" のもの |
| B-2 | 他のフィールドがすべてある／ない | 状態ごと（なし／null／文字列）に、`name`・`category`・`wantToBuy` のすべてが値を持つもの、すべてがなしのもの |
| B-3 | name と category が違う文字列 | 両方の最後の組が文字列で、値が違う |
| B-3 | wantToBuy の 4 状態 | true、false、null、なしをそれぞれ数える |
| B-3 | 重複の後の null | `name`（または `category`、`wantToBuy`）の前の組が値を持ち、最後の組が `null` |
| B-3 | 正規でない綴り | `name` / `category` / `wantToBuy` の最後の組の綴りが正規の綴り以外で、値を持つ |
| B-4 | 不正な型の種類ごと | 最後の `imageUrl` の組が数値、真偽値、オブジェクト、配列のそれぞれ |
| B-4 | 前に正しい値がある重複 | 最後の組が不正な型で、それより前の組に文字列か `null` がある |
| B-4 | 他のフィールドが値を持つ | `name`・`category`・`wantToBuy` のいずれかが値を持つ（Bind が成功し、`parseImageURLPatch` まで進んだうえでの 400 であることは、メッセージの判定で確かめる） |

ミューテーション:

「Check」は B-2 の状態ごとの `rapid.Check`（なし／null／文字列。B-3 の観点を含む）と B-4 の `rapid.Check`、B-1 の `rapid.Check` を指す。「落ちないはずのもの」には、書き換えた行を通らないか、通っても結果が変わらないことがコードから確実に言えるものだけを挙げる。

| ミューテーション | 落ちるべきプロパティ | 落ちないはずのもの（区別できていることの確認） |
|----------------|-------------------|------------------------------------------|
| `null` の判定（`bytes.Equal(raw, []byte("null"))`）を外す | B-1「null」、B-2「null」の Check（`json.Unmarshal` は `null` を string に入れてもエラーを返さないので、400 ではなく `Value == &""` になる） | B-1「長さ 0」「文字列」「不正な型」、B-2「なし」「文字列」の Check、B-4 |
| 長さ 0 の判定（`len(raw) == 0`）を外す | B-1「長さ 0」、B-2「なし」の Check（長さ 0 の `json.Unmarshal` がエラーになり、400 `Invalid imageUrl` が返る） | B-1「null」「文字列」「不正な型」、B-2「null」「文字列」の Check、B-4 |
| 不正な型でエラーを返さず `nil, nil` にする（`if err != nil { return nil, nil }`） | B-1「不正な型」、B-4（200 が返り、repository が呼ばれる） | B-1「長さ 0」「null」「文字列」、B-2 の 3 つの Check（最後の組が不正な型のボディを作らない。前の組の不正な型は `parseImageURLPatch` に届かない） |
| handler で `parseImageURLPatch` のエラーを無視する（`imageURLPatch, _ :=`） | B-4 | B-1 全体（関数そのものは変わらない）、B-2 の 3 つの Check |
| `UpdateParams` に `ImageURL` を渡し忘れる | B-2「null」「文字列」の Check | B-1 全体、B-2「なし」の Check（期待値も nil）、B-4（repository に届く前に 400） |
| `UpdateParams` に `WantToBuy` を渡し忘れる | B-2 の 3 つの Check のうち、`wantToBuy` が true / false のもの（B-3「wantToBuy をそのまま渡す」） | B-1 全体、B-4 |
| `Name` と `Category` を取り違える（`Name: req.Category, Category: req.Name`） | B-2 の 3 つの Check のうち、`name` と `category` の状態が違うもの（B-3「name / category」） | B-1 全体、B-4 |
| 空文字を NULL として扱う（文字列の分岐で `s == ""` なら `Value: nil`） | B-1「文字列」（s == ""）、B-2「文字列」の Check（s == ""） | B-1「長さ 0」「null」「不正な型」、B-2「なし」「null」の Check、B-4 |
| `null` の判定を文字列の中身で行う（`strings.Contains(string(raw), "null")`） | B-1「文字列」（s == "null"、s が `null` を含む）、B-2「文字列」の Check（同） | B-1「長さ 0」「null」、B-2「なし」「null」の Check。B-1「不正な型」と B-4 は、`[null]` などが `Value: nil` で受理されるので落ちてもよい（落ちなくてもよい） |

エスケーパーが `\/`・BMP の `\uXXXX`・サロゲートペアを実際に出していることは、分布確認の分類で数える。文字列のアンエスケープの扱いを変えるミューテーション（例: サロゲートペアを含む raw だけ値を変える）は、B-1「文字列」と B-2「文字列」の Check で検出できる（レビューで実測: PatchImageURLString が 5/5 で検出）。

**実行時間:** ボディは数個から十数個の組で、`rapid.Check` は既定の 100 試行、Check は B-1 が 1〜2 個、B-2 が 3 個、B-4 が 1 個。`httptest` で Echo を通すだけなので、ファイル全体で 1 秒程度に収まる見込み。失敗した場合は、rapid が出力する縮小済みの反例を例ベースのテストとして `stock_item_test.go` に固定する（design.md Risks）。
