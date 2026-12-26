## Context

#401 の Why のとおり。`sourceUrl` は作成時だけ設定し、PATCH では扱っていない。

## Decisions

1. **spec を実装に合わせる**（Issue #401 でユーザーと合意）。PATCH で `sourceUrl` を更新できるようにする案は、編集する画面がなく使い道がないため採らない
2. **PATCH の `sourceUrl` は「無視する」と spec に書く**。400 で拒否する案は、今の振る舞い（未知のキーと同じく無視）を変え、古いクライアントを壊しうるため採らない
3. **使われていない型は消す**。残すと「PATCH で `sourceUrl` を扱える」と読み違える
4. **プロパティテストは `sourceUrl` を無視されるキーとして生成する**。#324 では扱いが決まっていなかったので生成しなかった。spec で決まるので、振る舞いを固定する

## Risks / Trade-offs

- [将来 `sourceUrl` を編集したくなる] → そのときに PATCH の対応と spec を足す。今の型は SQL とつながっていないので、残しても役に立たない
- [Scenario の名前「Update sourceUrl」が残る] → openspec は MODIFIED で既存の Scenario を落とせない（validate と archive が拒否する）。名前はそのままにし、中身を「PATCH の `sourceUrl` は無視され、値は変わらない」に書き換える
