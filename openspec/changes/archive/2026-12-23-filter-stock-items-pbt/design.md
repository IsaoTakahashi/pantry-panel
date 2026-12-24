## Context

- `filterStockItems(items, condition)` は `items` に 3 つの `filter` を順にかける
  - `wantToBuyOnly` が true なら `item.wantToBuy` が true のものだけ
  - `condition.category` が truthy なら `item.category === condition.category` のものだけ（`null` と空文字はどちらも「全部」）
  - `item.name.includes(condition.searchText)`（空文字は常に一致）
- 呼び出し元は `StockItemsClient.tsx` の 1 か所（`useMemo`）。`FilterBar` は select の空文字を `null` に直してから渡す。検索文字列は入力されたまま（trim しない）
- `String.prototype.includes` の性質として、比較は UTF-16 のコード単位の列で行われる。大文字小文字・全角半角・Unicode の正規化（NFC と NFD）はどれも区別される。孤立したサロゲートを検索すると、絵文字の片割れにも一致しうる
- 入力の順序は呼び出し元（`useStockItems`）が `sorted_at` の降順に並べたもの。`filterStockItems` は並べ替えをしないので、「順序を保つ」は「入力の部分列になる」と同じ意味になる

## Goals / Non-Goals

**Goals:**
- Issue #325 に挙がったプロパティ（部分集合・順序、健全性、完全性、単調性、恒等、冪等、文字列）を、狙った入力が実際に生成されていることを確かめたうえで検証する
- 商品名検索の照合規則を spec に記録する

**Non-Goals:**
- 照合規則の変更（大文字小文字・全角半角の同一視、trim、正規化）。必要なら別 Issue
- `FilterBar` / `StockItemsClient` の UI のテスト（既存の例ベースのテストと E2E で押さえている）
- 他の Sub-Issue（#322）

## Decisions

1. **テストは別ファイル `frontend/src/lib/filterStockItems.property.test.ts` に置く**。既存の `filterStockItems.test.ts` は残す。fast-check は `import * as fc from "fast-check"` で読み込み、v4 / v5 の両方で通る書き方にする（#388）
   - `fc.assert` は、同期の `fc.property` でも async の `it` の中で `await` する。v5 の `fc.assert` は失敗時に例外を投げず reject された Promise を返すため、`await` しないと `it` は passed のまま、失敗は Unhandled Rejection としてしか出ない（2026-12-23 に v5.0.1 で実測。vitest の終了コードは 1 になるが、どのテストが落ちたか分からない）
   - `fc.sample` は `await` し、引数はオブジェクト（`{ numRuns, seed }`）で渡す
2. **生成器は、条件が実際に効く入力に寄せる**
   - 商品名・カテゴリ・検索文字列を小さなアルファベット（例: `醤`、`油`、`a`、`A`、`ａ`、`Ａ`、`ｶ`、`ガ`、`ｶﾞ`、半角空白、全角空白、絵文字）から作る。任意の Unicode 文字列だけだと、検索文字列がどの商品名にも含まれず、「一致する」側のケースがほとんど出ないため
   - 検索文字列の一部は、生成した商品の名前の部分文字列から取る（一致するケースを確実に作る）
   - カテゴリの条件は、`null`、空文字、生成した商品のカテゴリのどれか、どの商品にもないカテゴリから選ぶ
   - `id` は一意にし、結果と入力の対応を要素の同一性（参照）で判定する
3. **期待値は条件ごとの述語から独立に書く**。`matches(item, condition)` を、3 つの条件を AND した述語として、テストの中に実装とは別の形（1 つの式）で書く。部分列の判定は、入力の添字が単調増加になることで確かめる
4. **照合規則のプロパティは、spec のシナリオに対応させる**
   - 大文字小文字: 名前が検索文字列を含まず、`toLowerCase` すると含むようになる組を作り、結果に入らないことを確かめる
   - 全角半角: 名前が検索文字列を含まず、NFKC で正規化すると含むようになる組を作り、結果に入らないことを確かめる
   - 前後の空白: 検索文字列の前後に空白を足すと、名前がその空白を含まない限り結果に入らない
   - 空文字: 検索文字列が空なら、結果は他の 2 条件だけで決まる
5. **狙った入力が生成されていることを確かめる**。#321 の前例どおり、`fc.sample` で一定数を取り出して分類ごとの件数を数え、`expect` で 1 件以上あることを判定する（例: 結果が空・全件・その中間、3 条件のそれぞれが効いて要素が減るケース、大文字小文字だけが違う組、NFKC でだけ一致する組）。分類は、狙った分岐に固有の条件で決める（`specs/testing-decision-log.md` 2026-11-11）
6. **プロパティが実際に効くことを確かめる**。`filterStockItems.ts` を一時的に壊し（`wantToBuyOnly` の判定を反転する、カテゴリを部分一致にする、名前を `toLowerCase` して比べる、検索文字列を `trim` する、結果を逆順にする、など）、該当するプロパティが落ちることを確認してから戻す。この変更はコミットしない。一覧と期待は proposal.md の「テストの有効性確認」の表を正とする

## Risks / Trade-offs

- [期待値の述語が実装と同じ形になる] → 実装は `filter` を 3 回つなぐ形、述語は 1 つの式。完全に独立にはならないが、性質（部分列、単調性、冪等）は述語に頼らずに確かめられる
- [spec に書いた照合規則が利用者の期待と違う] → 今回は現状の記録にとどめ、変えるなら別 Issue で決める（proposal の合意）
- [ランダム性で CI が不安定になる] → 失敗時は fast-check の seed と縮小済みの反例を、例ベースのテストとして `filterStockItems.test.ts` に固定する
