## Context

- `UpdateStockItemRequest` は `Name *string`、`Category *string`、`WantToBuy *bool`、`ImageURL json.RawMessage`。Echo の `c.Bind` が JSON ボディを `encoding/json` でデコードする
- `encoding/json` の挙動のうち、この変換に効くもの
  - `json.RawMessage` は、キーがなければ長さ 0 のまま。値が `null` のときも `UnmarshalJSON([]byte("null"))` が呼ばれるので、`null` の 4 バイトが入る。前後の空白は含まれない
  - キー名は大文字小文字を区別せずに照合する（`"ImageUrl"`、`"IMAGEURL"` も `imageUrl` に入る）
  - 同じキーが複数あれば、後のものが使われる
  - `*string` / `*bool` に `null` を入れると nil（「変更しない」と同じ）になる。`imageUrl` だけが `null` と「キーなし」を区別する
- `parseImageURLPatch(raw)`: 長さ 0 → nil、`null` → `&ImageURLUpdate{Value: nil}`、それ以外は `json.Unmarshal` で string に入れ、失敗すればエラー
- handler は `parseImageURLPatch` のエラーで 400 を返し、repository を呼ばない。成功すれば `UpdateParams{Name, Category, WantToBuy, ImageURL}` を作って `repo.Update` に渡す。`SourceURL` は常に nil（proposal の「食い違い」を参照）
- 既存の例ベースのテスト `TestUpdate`（`handler/stock_item_test.go`）と `mockStockItemRepo` は残す

## Goals / Non-Goals

**Goals:**
- `parseImageURLPatch` と PATCH handler の変換（ボディ → `UpdateParams`）を、ボディの組み立て方を広く変えて検証する
- 狙った入力（3 状態のそれぞれ、他フィールドとの組み合わせ、書き方の揺れ、不正な型）が実際に生成されていることを確かめる

**Non-Goals:**
- SQL の性質（冪等性、`sorted_at`、`COALESCE` による部分更新）。DB を使う統合テストの範囲で、この change では扱わない
- `sourceUrl` の PATCH（未実装。別 Issue で扱う）
- 404 / 409 / 500 の写像（既存の例ベースのテストで押さえている）

## Decisions

1. **テストは `backend/handler/stock_item_property_test.go`（package handler）に置く**。非公開の `parseImageURLPatch` をそのまま呼ぶ。rapid の使い方は #323（`backend/main_property_test.go`）に揃える
2. **ボディはモデルから組み立てる**
   - 各フィールドの状態をモデルとして先に生成する: `name` / `category` は「なし／null／文字列」、`wantToBuy` は「なし／null／true／false」、`imageUrl` は「なし／null／文字列／不正な型（数値・真偽値・オブジェクト・配列）」
   - そこから JSON のボディを文字列として組み立てる。組み立ての揺れとして、キーの順序、キーと値の前後の空白、キー名の大文字小文字（`imageUrl` / `ImageUrl` / `IMAGEURL`）、未知のキーの追加、同じキーの重複を生成する
   - 空白は JSON が認める 4 種（` `、`\t`、`\n`、`\r`）に限る（`\v` などはデコードエラーになる）
   - 重複キーの前の値: `name` / `category` / `wantToBuy` は正しい型か `null` に限る（`{"name":1,"name":"x"}` は型エラーで Bind が 400 を返すため）。`imageUrl` は任意の JSON の値でよい（不正な型の後に文字列が来るボディは受理される）
   - 文字列の値は、正しい UTF-8 の任意の文字列（Unicode、`"`、`\`、`/`、制御文字を含む）にする。JSON にするときは、文字ごとにエスケープの形（そのまま、`\uXXXX`、サロゲートペア、`\/` などの短い形）を選ぶテスト用のエスケーパーを使う。`json.Marshal` だけでは `\/`・`\uXXXX`・サロゲートペアのアンエスケープを試せないため。期待値はモデルの文字列のままにする
3. **期待値はモデルから直接求める**
   - `imageUrl` なし → `ImageURL == nil`、null → `ImageURL != nil && ImageURL.Value == nil`、文字列 s → `*ImageURL.Value == s`、不正な型 → 400 で repository は呼ばれない
   - `name` / `category` / `wantToBuy`: なしと null → nil、値 → その値
   - 重複したキーは、最後の値のモデルを期待値に使う
   - 期待値の計算に `encoding/json` のデコードを使わない（実装と同じ経路を写さない）
4. **repository は spy にする**。`Update` の呼び出し回数と、受け取った id・groupID・`UpdateParams` を記録し、固定の `StockItem` を返す。既存の `mockStockItemRepo` を使えるならそれを使い、足りなければテストファイルの中に小さな spy を書く
5. **`parseImageURLPatch` の単体プロパティ**では、`json.RawMessage` として渡すバイト列を直接作る（handler を通すと空白が取り除かれるので、関数単体では `null` の前後に空白がある入力は来ない。来ない入力は対象にしない）
6. **`rapid.Check` は、`imageUrl` の（重複を解決した後の）最後の状態ごとに分ける**。1 つにまとめると、ミューテーションで「落ちないはずのもの」を区別できないため
7. **狙った入力が生成されていることを確かめる**。#323 と同じく、プロパティの中で分類ごとの件数を数え、`rapid.Check` のあとで各分類が 1 件以上あることを判定する（3 状態 × 他フィールドの有無、キー名の大文字小文字違い、重複キー、不正な型の各種類）
8. **プロパティが実際に効くことを確かめる**。`stock_item.go` を一時的に壊し（`null` の判定を外す、長さ 0 の判定を外す、不正な型でエラーを返さず nil にする、`UpdateParams` に `ImageURL` を渡し忘れる、`WantToBuy` を渡し忘れる、など）、該当するプロパティが落ちることを確認してから戻す。この変更はコミットしない。一覧と期待は proposal.md の「テストの有効性確認」の表を正とする

## Risks / Trade-offs

- [`encoding/json` の挙動（キーの大文字小文字、重複キー）に依存する期待値] → Go の仕様として文書化されている挙動。Go の更新（`encoding/json/v2` への移行など）でこれが変わったら、実際に API の振る舞いが変わるので、テストが落ちるのが正しい
- [期待値の基準が実装と同じ誤りを持つ] → 期待値はモデルから求め、デコードを経由しない
- [ランダム性で CI が不安定になる] → 失敗時の反例は例ベースのテストとして `stock_item_test.go` に固定する
