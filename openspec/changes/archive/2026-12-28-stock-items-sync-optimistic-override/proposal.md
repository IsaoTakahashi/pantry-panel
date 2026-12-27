## Why

`tools/stock-items-sync/` のモデルは、#419（#413）・#428（#424）より後の `useStockItems.ts` を表していない（#435）。今のコードでは、買いたいの切り替えの保留中、`applyFetched` と `applyLocal` がその商品の wantToBuy を押した値で上書きする（`withOptimisticWantToBuy`）。モデルの `Respond` は今も「読んだ時点の `db` で置き換える」としていて、`CurrentNoOverwrite`（#415 の修正の目標）が pass するという保証も、この経路を含んでいない。#396 のレビューで、上書きが他の端末の新しい切り替えを隠したまま落ち着く手順が指摘された（未検証）。

## What Changes

- モデルに楽観的な上書きを入れる。定数 `OptimisticOverride`（#419 より前は FALSE）と `MaskNewer`（上書きが、切り替え自身の書き込みより後にコミットされた同じ商品への書き込みを隠すか。TRUE が今のコード）を足す。他の端末の書き込みに、どの切り替えの商品を逆の値にするか（`tgt`）を持たせる
- `CurrentNoOverwrite` を上書きありで検査し、fail を期待する（新しい発見 #435：保留中に他の端末が同じ商品を切り替えると、取得の反映と切り替えの `applyLocal` が押した値で隠し、取り直さずに落ち着く）
- 上書きが新しい書き込みを隠さない設定 `CurrentNoOverwriteNoMask` を足し、pass を期待する（#415 と #435 の修正の目標。他の経路が壊れていないことを守る）
- `Current` は上書きありにする（fail のまま）。`Incident338`・`Incident389`・`PerPathGuard` は #419 より前なので上書きなし
- README（対応表の行番号、設定の表、反例、pass が自明でないこと、範囲外の一覧に #396 と #421）を今のコードに合わせる。`covered.tsv` に `api.ts` を足し、ハッシュを更新する
- プロダクトコードは変えない。新しい発見の Issue はこの change では作らない

## Capabilities

### New Capabilities
（なし）

### Modified Capabilities
- `stock-items-sync-model`：「落ち着いたら一覧が DB と一致する」の設定と期待する判定を、楽観的な上書きを含む今のコードに合わせる

## Impact

- `tools/stock-items-sync/`（モデル、cfg、`expect.tsv`、`covered.tsv`、README）
- formal の CI の tlc の時間（設定が 1 つ増える。増える設定は旧 `CurrentNoOverwrite` と同じ状態空間で、約 6 秒）
