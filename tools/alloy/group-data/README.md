# group-data: グループ・招待・在庫のデータモデルと権限の Alloy モデル

グループ・メンバー・招待・在庫のテーブル、公開 API ロール（`anon`、`authenticated`）の権限と RLS、Go API の `RequireGroup` を、Alloy 6 でモデル化したもの（Issue #320、openspec change `group-alloy-model` の design.md D1〜D7）。テーブルを関係で書き、操作をトランザクションの段階（SQL 文の単位）に分けて交互に進める。

今のコードを `model/Current.als`、#320 で決めた仕様（#431 で実装する）を `model/Target.als` で検査する。`Target` はすべての性質が成り立ち、`Current` は満たさない性質を反例が出る（`expect 1`）として固定している。`Current` の反例のうち 4 つは仕様の違いではなく今のコードの不具合で、手元の Postgres 17 で再現した（[今のコードの反例](#今のコードの反例)）。

```sh
tools/alloy/check.sh tools/alloy/group-data            # 全コマンドを実行し、各コマンドの expect と照合する
tools/alloy/check.sh --rehash tools/alloy/group-data   # 実装と照合し直したあと、covered.tsv のハッシュを更新する
```

終了コードは 0（期待どおり）、1（判定が期待と違う。モデルがコンパイルできない場合も含む）、2（判定は期待どおりだが、covered.tsv の実装ファイルが変わったか、`backend/db/migrations` にマイグレーションが増えた・減った）、3（検査を実行できない。`expect` の無いコマンドも含む）。2 が出たら、変わったファイルや増えたマイグレーションを下の対応表と見比べ、モデルを直すか、直す必要がないと確かめてから `--rehash` する（`covered.tsv` のハッシュと `migrations.txt` の一覧を記録し直す）。増えたマイグレーションがモデルに関わるなら、`covered.tsv` にも足す。`backend/handler/stock_item.go` や `backend/main.go` には関係のない処理もあるので、それらの変更でも 2 になる。

反例を見るには、`check.sh` が最後に出す一時ディレクトリの `receipt.json` を読むか、次のようにテキストで出す（java は `.mise.toml` のもの）。

```sh
mise exec java -- java -jar ~/.cache/pantry-panel-alloy/alloy-6.2.0.jar exec -f -t text -c NoDeadlock_cur -o /tmp/out tools/alloy/group-data/model/Current.als
```

## ファイル

| ファイル | 中身 |
|------|------|
| `model/lib/groupdata.als` | 共通のモジュール。テーブル・外部キー・一意性、リクエストと段階、行ロック、権限と RLS、`RequireGroup`、両方の設定で同じ操作の部品（グループの作成、在庫・招待の追加、グループの削除の後半）、性質 |
| `model/Current.als` | 今のコードの操作（招待の受け入れ、グループの削除の前半、ロック待ちとデッドロック）、トレース、コマンド |
| `model/Target.als` | #431 で実装する形の操作（同上と招待の取り消し）、トレース、コマンド |
| `covered.tsv` | モデルが対応する実装ファイルとそのハッシュ |
| `migrations.txt` | モデルを最後に実装と照合したときの `backend/db/migrations` のファイル名の一覧。新しいマイグレーションは `covered.tsv` に載っていなくても、`check.sh` がずれとして出す |

## 決めた仕様（#320、#431 で実装）

- **作る**: グループのメンバーなら誰でも作れる。作るときに参加人数の上限を 1〜10 人で決める。既定は 1 人。有効期限は 7 日間
- **取り消す**: 招待を作った人と、グループの owner が取り消せる。招待のグループをアクティブなグループにしたときだけ取り消せる（別のグループの owner は取り消せない）。取り消した招待は期限内でも使えない
- **受け入れる**: 期限内で、取り消されておらず、参加人数が上限に達していなければ参加できる
- **既にメンバーの人の受け入れ**: 何も変えずに成功する。参加人数に数えず、招待が期限切れ・取り消し済み・上限に達していても 409・410 にしない
- **owner**: アプリの操作だけでは、owner のいないグループはできない。Supabase でのアカウントの削除（`auth.users` への cascade）は対象外で、owner のアカウントが消えるとグループに owner がいなくなる。引き継ぎの機能は作らない
- **グループの削除**: グループのメンバー・招待・在庫はすべて消える。削除と同時に在庫の追加や招待の受け入れが起きても、サーバーエラー（500）にならず、成功か決まったエラーで終わる

## テーブルと実装の対応

| モデル | 実装 | モデルでの扱い |
|------|------|------|
| `Group`、`LiveGroup` | `groups`（005 の 1〜5 行目） | 行の id は変わらず、使い回されない（UUID）。`LiveGroup` が今ある行 |
| `members`、`owners` | `group_members`（005 の 9〜15 行目）。PK `(group_id, user_id)`、`role` は owner か member | 関係なので 1 組に 1 行。`owners` は `role = 'owner'` の行。役割を変える API は無い |
| `Inv`、`LiveInv`、`uses`、`Expired` | `invitations`（005 の 17〜24 行目）の `token`、`group_id`、`created_by`、`use_count`、`expires_at` | `Expired` は `expires_at` を過ぎた招待。時間が進むと `expire` で増える |
| `limit`、`Revoked` | #431 で足す列 | `Current` では列が無い。`limit` は仕様が与える上限として性質の判定にだけ使い、`Revoked` は空のまま |
| `joined` | （列ではない。ゴースト） | 招待の受け入れで新しく `group_members` の行ができた人 |
| `Item`、`LiveItem` | `stock_items`（001、006、008、011） | `group_id` は NOT NULL で `groups` を参照し、`ON DELETE` が無い（NO ACTION）。`(name, group_id)` が一意（011） |
| 外部キーと cascade | `group_members.group_id`、`invitations.group_id` は `ON DELETE CASCADE`（005 の 10、19 行目）。`stock_items.group_id` は NO ACTION（006） | `RefIntegrity` で検査する。`auth.users` への外部キー（005 の 27〜37 行目）は、アカウントの削除を扱わないので入れていない |

## 操作と実装の対応

各リクエストは `S0` から `Done` まで、1 歩に 1 段階ずつ進む。段階は 1 つの SQL 文か、トランザクションの中で他のトランザクションと関わらない文のまとまり。行番号は 2026-12-27 時点。

### 両方の設定で同じもの（`lib/groupdata.als`）

| 操作 | 実装 | モデルでの扱い |
|------|------|------|
| `createGroup` | `handler/group.go` の `CreateGroup`（37 行目）、`repository/group_pg.go` の `CreateGroup`（50〜73 行目）。`INSERT INTO groups` と `INSERT INTO group_members (..., 'owner')` を 1 つのトランザクションで | コミットまで他から見えないので 1 歩 |
| `requireGroupStage` | `middleware/auth.go` の 70〜97 行目（`FindMembershipsByUserID`、`group_pg.go` 20 行目）。`main.go` の 115〜117、122〜128 行目で `jwtGroupMW` を付けた経路 | 自動コミットの `SELECT`。アクティブなグループのメンバーでなければ 403。在庫の追加と招待の作成では、次の `INSERT` とは別の段階 |
| `insertItem` | `handler/stock_item.go` の `Create`（58〜83 行目）、`repository/stock_item_pg.go` の `Create`（35〜40 行目） | 自動コミットの `INSERT`。グループが無ければ 23503（`Current` は 500、`Target` は 404）、同じ名前があれば 23505 → 409。削除中の同じ名前の行があれば、その削除の終わりを待つ |
| `insertInvitation` | `handler/group.go` の `CreateInvitation`（132〜147 行目）、`group_pg.go` の `CreateInvitation`（89〜113 行目） | 自動コミットの `INSERT`。グループが無ければ 23503（`Current` は 500。ハンドラはすべてのエラーを 500 にする。`Target` は 404） |
| `deleteItemsStage` | `group_pg.go` の `DeleteGroup` の 1 文目（188 行目） | グループの在庫の行を消す（`doomed`）。コミットまでは他から見える |
| `deleteGroupCommit` | `DeleteGroup` の 2 文目（193 行目）の終わりと `COMMIT`（201 行目）。ハンドラは 23503 も 500 にする（`group.go` 122〜127 行目） | cascade で招待の行を消す（他が行ロックを持てば待つ）。NO ACTION の確認で、コミット済みの在庫が残っていれば 23503 → ロールバックして 500 |
| `expire` | `group_pg.go` の 160 行目（`time.Now().After(expiresAt)`） | 時間が進み、招待の期限が切れる |

### `Current`（今のコード）

| 段階 | 実装 | モデルでの扱い |
|------|------|------|
| 受け入れ `S0` `acceptLock` | `group_pg.go` の `AcceptInvitation`（142 行目）の `SELECT ... FOR UPDATE`（152 行目）と期限の確認（160 行目）。ハンドラは `ErrNotFound` を 404、`ErrInvitationExpired` を 410、他を 500 にする（`group.go` 161〜169 行目） | 招待の行ロックを取る。行が無ければ 404、期限切れなら 410 |
| 受け入れ `S1` `acceptInsert` | 165 行目の `INSERT ... ON CONFLICT DO NOTHING` | 新しい行ならグループの行に KEY SHARE を取る。他のトランザクションがグループの行を持てば待つ（[抽象化の前提](#抽象化の前提)） |
| 受け入れ `S2` `acceptCommit` | 172 行目の `UPDATE ... use_count + 1` と `COMMIT`（178 行目） | 既にメンバーでも `use_count` を増やす |
| 削除 `S0` `deleteItems` | `group.go` の `DeleteGroup` の owner の確認（115〜120 行目）と `group_pg.go` の 188 行目 | owner でなければ 403 |
| 削除 `S1` `deleteGroupRow` | 193 行目の `DELETE FROM groups` | グループの行を取る（KEY SHARE や FOR UPDATE の持ち主がいれば待つ）。行が無ければ 404（197 行目） |
| 削除 `S2` `deleteFinish` | 193 行目の文の終わりと `COMMIT` | `deleteGroupCommit` |
| 取り消し `revokeNoRoute` | （API が無い） | 404 で何も変えない |
| `deadlockAbort` | Postgres のデッドロックの検出（40P01）。どのハンドラも 500 にする | 待ちの輪ができたら、その中の 1 つを 500 で終わらせる |

### `Target`（#431 で実装する形、design.md D6）

| 段階 | 実装する SQL | モデルでの扱い |
|------|------|------|
| 受け入れ `S0` `acceptLockGroup` | 招待の `group_id` を読み、`SELECT 1 FROM groups WHERE id = $1 FOR KEY SHARE` | グループの行に KEY SHARE。削除が行を持てば待ち、そのコミット後は行が無いので 404 |
| 受け入れ `S1` `acceptLockInv` | `SELECT ... FROM invitations WHERE token = $1 FOR UPDATE`、そのユーザーの `group_members` の行の確認、招待の確認 | 既にメンバーなら（コミット済みの行で判断）何も変えずに成功。そうでなければ、期限切れ・取り消し済みは 410、`use_count` が上限以上なら 409 |
| 受け入れ `S2` `acceptInsert` | `INSERT ... ON CONFLICT DO NOTHING` | 同じユーザーが同じグループの別の招待で行を入れかけていれば、そのコミットを待ち、行を入れない。`S3` で使った回数を数えずに成功する |
| 受け入れ `S3` `acceptCommit` | 行が入ったとき（`INSERT` の `RowsAffected` が 1 のとき）だけ `use_count + 1`、`COMMIT` | |
| 取り消し `S0` `revokeAuth` | 招待の `group_id` がアクティブなグループ（`X-Active-Group-ID`）と同じか（`inv.group_id == authInfo.GroupID`）、`RequireGroup`、作った人か owner かの確認 | どれかを満たさなければ 403。`requireGroup[r.by, r.rev.invGroup]` は、アクティブなグループが招待のグループと同じで、`RequireGroup` を通ることを表す |
| 取り消し `S1` `revokeUpdate` | `UPDATE invitations SET <取り消し> WHERE token = $1`（自動コミット） | 招待の行ロックを取るので、受け入れのトランザクションの終わりを待つ |
| 削除 `S0` `deleteLock` | owner の確認と `SELECT id FROM groups WHERE id = $1 FOR UPDATE` | 行が無ければ 404。`FOR NO KEY UPDATE` では外部キーの確認の KEY SHARE と衝突せず、不具合 2 の 23503 が戻るので、`FOR UPDATE` にする |
| 削除 `S1`、`S2` | 今と同じ 2 つの `DELETE` と `COMMIT` | |
| 在庫の追加、招待の作成 | 23503 を 404 にする | |

## 権限と RLS

| | `groups` | `group_members` | `invitations` | `stock_items` | `render_timings` |
|------|------|------|------|------|------|
| RLS | 有効（013） | 有効（007） | 有効（007） | 有効（003） | 有効（012） |
| `authenticated` の SELECT のポリシー | 無し | `user_id = auth.uid()`（010） | 自分のグループの行（007） | 自分のグループの行（007） | 無し |
| `anon` の SELECT のポリシー | 無し | 無し | 無し | 無し（003 のポリシーを 007 で削除） | 無し |
| 公開 API ロールの権限 | SELECT だけ（013 で INSERT、UPDATE、DELETE、TRUNCATE を取り消した） | 同左 | 同左 | 同左 | 同左 |

`lib/groupdata.als` の `fact Migrations` がこの表で、Go API の接続ロール（`Backend`）はテーブルの持ち主として RLS を通らない。007 のポリシーの副問い合わせ（`SELECT group_id FROM group_members WHERE user_id = auth.uid()`）は同じロールで実行されるので、`group_members` 自身の RLS（010）を通した行で評価する（`policyGroups`）。Realtime（002 で `stock_items` を `supabase_realtime` の publication に入れた）は、購読者のロールが RLS で SELECT できる行の INSERT と UPDATE だけを届けるものとした（`realtimeDelivers`）。DELETE はモデルに入れていない。Supabase Realtime は DELETE のイベントに RLS を当てられず、RLS のあるテーブルでは `old` に主キーだけを入れて、テーブルの購読者全員に届ける。フロントエンド（`frontend/src/lib/useStockItemsRealtime.ts`）は `stock_items` 全体を `event: "*"`、filter 無しで購読しているので、他のグループの在庫が消えても、その行の id を受け取って一覧を取り直す。漏れるのは消えた行の id だけで、名前などの中身は届かない（#439）。TRUNCATE は RLS を通らないので、権限だけで決まる（`canWrite`）。

## 性質

| 性質 | 意味 |
|------|------|
| `RefIntegrity` | コミット済みの状態で、存在しないグループを指すメンバー・招待・在庫が無い（グループを削除すると、そのメンバー・招待・在庫は残らない、と同じ） |
| `UniqueItemNames` | 同じグループに同じ名前の在庫が 2 つ無い |
| `OwnerExists` | どのグループにも owner がいる |
| `PublicCannotWrite` | 公開 API ロールは 5 つのテーブルのどれにも書き込めない |
| `GroupsHidden` | 公開 API ロールは `groups` を読めない |
| `RowsSeenByMembersOnly` | `authenticated` が見るのは、ちょうど自分のグループの在庫と招待、自分の `group_members` の行。`anon` は何も見ない |
| `RealtimeOwnGroupsOnly` | Realtime は、所属しないグループの在庫の INSERT と UPDATE を届けない（DELETE は例外。[権限と RLS](#権限と-rls)） |
| `RequireGroupMatchesRls` | `RequireGroup` がグループ g を許す ⇔ RLS が g の在庫を見せる |
| `LimitRespected` | 招待で増えたメンバーの数が、招待の上限を超えない（同時の受け入れを含む） |
| `UsesCountNewMembers` | `use_count` は招待で増えたメンバーの数と等しい（既にメンバーの人の受け入れを数えない） |
| `MemberAcceptNoop` | 既にメンバーの人の受け入れは、招待が期限切れ・取り消し済み・上限に達していても成功し、メンバーも招待の `use_count` も変えない |
| `RevokeStopsJoins` | 拒否（403）されなかった取り消しのリクエストが終わったあとは、その招待で参加する人はいない |
| `RevokeByCreatorOrOwner` | 招待を取り消せるのは、作った人とグループの owner だけ |
| `NoDeadlock` | 待ちの輪ができない |
| `NoServerError[k]` | 種類 k のリクエストが 500 で終わらない |

`Integrity` は `RefIntegrity`、`UniqueItemNames`、`OwnerExists` を、`AccessControl` は権限と RLS の 5 つをまとめたもの。状態だけで決まるので、1 つのコマンドでまとめて検査する。

## コマンドと期待

各コマンドは動かすリクエストを決め（それ以外のリクエストは 0 個）、それらがすべて終わるだけの歩数を上限にしている。各リクエストは各段階を高々 1 回しか通らず（デッドロックで止まるときは、残っていた段階の 1 つの代わりになる）、各招待の期限切れも高々 1 回なので、k 回の遷移には k + 1 個の状態で足りる。したがって、決めたリクエストの範囲では、短い順序だけでなくすべての交互の順序を検査している。初期状態は、どの性質も満たす任意の状態（グループ・メンバー・招待・在庫がすでにある）にした。

段階の数: `Current` はグループの作成 1、招待の作成 2、受け入れ 3、取り消し 1、削除 3、在庫の追加 2。`Target` は 1、2、4、2、3、2。

権限と RLS の性質（`AccessControl`）は、コミット済みの行だけで決まる。初期状態は `Integrity` を満たす任意の行で、到達できる状態はどれも `Integrity` を満たす（`Integrity_*` で検査）ので、初期状態だけを検査すれば到達できるすべての状態を覆う。`fact Migrations` が権限と RLS の表（`Acl`）を固定するので、`AccessControl_*` は実際には `Acl` の表と行の関係についての静的な検査になる。この検査に意味があることは、表を変える変異 M11〜M13 で反例が出ることで確かめている。`TwoGroupsOneMember_tgt` が、その初期状態に 2 つのグループの在庫と招待があり、片方だけのメンバーがいる場合を含むことを確かめる。

時間は Apple M シリーズの手元で SAT4J（`check.sh` の既定）を使ったもの。`check.sh` 全体（モデルごとに 1 つの JVM で全コマンドを続けて実行）で `Current` が 27 秒、`Target` が 145 秒、合わせて約 3 分（2026-12-27）。下の表の時間はコマンドごとの目安で、足しても `check.sh` 全体の時間にはならない（`Current` で約 40 秒）。1 秒未満のものも「1 秒」と書いているうえ、コマンドを 1 つだけ実行すると JVM の起動などで約 1 秒かかる（`AccessControl_cur` だけで 1.3 秒）。GitHub Actions の runner ではこれより遅くなりうるので、job の `timeout-minutes` は 15 にした。

### `Current.als`

| コマンド | 動かすリクエスト | 歩数の上限 | 期待 | 反例・例の長さ（状態） | 時間 |
|------|------|------|------|------|------|
| `Integrity_cur` | グループの作成・招待の作成・受け入れ・削除・在庫の追加を 1 つずつ | 14 | 0 | | 24 秒 |
| `AccessControl_cur` | なし（初期状態） | 1 | 0 | | 1 秒 |
| `UniqueItemNames_cur` | 削除 1、在庫の追加 2（名前は 1 つ） | 10 | 0 | | 1 秒 |
| `LimitRespected_cur` | 受け入れ 2 | 9 | 1 | 4 | 1 秒 |
| `UsesCountNewMembers_cur` | 受け入れ 2 | 9 | 1 | 4 | 1 秒 |
| `RevokeStopsJoins_cur` | 取り消し 1、受け入れ 2 | 10 | 1 | 5 | 1 秒 |
| `RevokeByCreatorOrOwner_cur` | 取り消し 1、受け入れ 2 | 10 | 0 | | 2 秒 |
| `NoDeadlock_cur` | 受け入れ 1、削除 1 | 9 | 1 | 4 | 1 秒 |
| `NoServerErrorAccept_cur` | 受け入れ 1、削除 1 | 9 | 1 | 5 | 1 秒 |
| `NoServerErrorCreateItem_cur` | 在庫の追加 1、削除 1 | 8 | 1 | 6 | 1 秒 |
| `NoServerErrorDelete_cur` | 在庫の追加 1、削除 1 | 8 | 1 | 6 | 1 秒 |
| `NoServerErrorCreateInv_cur` | 招待の作成 1、削除 1 | 8 | 1 | 6 | 1 秒 |
| `AcceptJoins_cur`（`run`） | 受け入れ 1 | 6 | 1 | 4 | 1 秒 |
| `ExpiredRefused_cur`（`run`） | 受け入れ 1 | 6 | 1 | 2 | 1 秒 |
| `DeleteRemovesAll_cur`（`run`） | 削除 1 | 6 | 1 | 4 | 1 秒 |
| `CreateItemSucceeds_cur`（`run`） | 在庫の追加 1 | 3 | 1 | 3 | 1 秒 |

`RevokeByCreatorOrOwner_cur` が成り立つのは、今のコードに取り消しの API が無く、取り消しが成功しないから（今のコードがこの仕様を満たしているわけではない）。反例はどれも上限の半分ほどで出る。上限は反例を見つけるためではなく、`expect 0` のコマンドがすべての順序を覆うために決めた。

### `Target.als`

| コマンド | 動かすリクエスト | 歩数の上限 | 期待 | 例の長さ（状態） | 時間 |
|------|------|------|------|------|------|
| `Integrity_tgt` | 招待の作成・受け入れ・取り消し・削除・在庫の追加を 1 つずつ | 16 | 0 | | 15 秒 |
| `IntegrityCreateGroup_tgt` | グループの作成・招待の作成・受け入れ・在庫の追加を 1 つずつ | 12 | 0 | | 5 秒 |
| `AccessControl_tgt` | なし（初期状態） | 1 | 0 | | 1 秒 |
| `UniqueItemNames_tgt` | 削除 1、在庫の追加 2（名前は 1 つ） | 10 | 0 | | 1 秒 |
| `LimitRespected_tgt` | 受け入れ 2（ユーザー 4） | 11 | 0 | | 5 秒 |
| `UsesCountNewMembers_tgt` | 受け入れ 2（ユーザー 4） | 11 | 0 | | 8 秒 |
| `MemberAcceptNoop_tgt` | 取り消し 1、受け入れ 2（ユーザー 4） | 13 | 0 | | 12 秒 |
| `RevokeStopsJoins_tgt` | 取り消し 1、受け入れ 2 | 13 | 0 | | 16 秒 |
| `RevokeByCreatorOrOwner_tgt` | 取り消し 1、受け入れ 2 | 13 | 0 | | 2 秒 |
| `NoServerErrorAccept_tgt` | 受け入れ 2、削除 1 | 14 | 0 | | 62 秒 |
| `NoServerErrorRevoke_tgt` | 受け入れ 1、取り消し 1、削除 1 | 12 | 0 | | 8 秒 |
| `NoServerErrorInsert_tgt` | 削除 2、在庫の追加 1、招待の作成 1 | 13 | 0 | | 21 秒 |
| `TwoGroupsOneMember_tgt`（`run`） | なし | 1 | 1 | 1 | 1 秒 |
| `TwoAcceptsOneJoins_tgt`（`run`） | 受け入れ 2 | 11 | 1 | 7 | 1 秒 |
| `MemberAcceptKeepsSlot_tgt`（`run`） | 受け入れ 2 | 11 | 1 | 7 | 2 秒 |
| `MemberAcceptsFullLink_tgt`（`run`） | 受け入れ 1 | 7 | 1 | 3 | 1 秒 |
| `MemberAcceptsRevokedLink_tgt`（`run`） | 取り消し 1、受け入れ 1 | 9 | 1 | 5 | 1 秒 |
| `LimitTwoAdmitsTwo_tgt`（`run`） | 受け入れ 2 | 11 | 1 | 9 | 1 秒 |
| `RevokeWaitsForAccept_tgt`（`run`） | 取り消し 1、受け入れ 1 | 9 | 1 | 7 | 1 秒 |
| `RevokedLinkRefused_tgt`（`run`） | 取り消し 1、受け入れ 1 | 9 | 1 | 5 | 2 秒 |
| `OthersRevokeRefused_tgt`（`run`） | 取り消し 1 | 4 | 1 | 2 | 1 秒 |
| `DeleteWaitsForAccept_tgt`（`run`） | 受け入れ 1、削除 1 | 10 | 1 | 8 | 2 秒 |
| `AcceptAfterDelete404_tgt`（`run`） | 受け入れ 1、削除 1 | 10 | 1 | 5 | 1 秒 |
| `CreateItemAfterDelete404_tgt`（`run`） | 在庫の追加 1、削除 1 | 8 | 1 | 6 | 1 秒 |
| `DeleteRemovesAll_tgt`（`run`） | 削除 1 | 6 | 1 | 4 | 1 秒 |

`NoDeadlock` は `Target` では個別に検査しない。デッドロックができれば、`deadlockAbort` が輪の中のリクエストを、残っていた段階の 1 つの代わりに 500 で終わらせるので、同じ歩数の上限の中で `NoServerError[Req]` が破れる（変異 M4 で確かめた）。

`LimitRespected_tgt` を受け入れ 2 つにしているのは、初期状態に上限の 1 人手前の招待（上限 1 で 0 人、上限 2 で 1 人）を置けるので、どちらの上限でも境目での 2 人の競合を検査できるから。受け入れ 3 つ・ユーザー 4 人・15 歩では、SAT ソルバーが数分で終わらなかった。上限を 1 と 2 に絞ったのも同じ理由で、上限を超えるには上限 + 1 人の参加が要り、競合の形は上限の値によらない。

1 つのコマンドで全種類のリクエストを任意の数だけ動かす（`4 Req` のように種類を決めない）と、8 歩でも 1 分、17 歩では 10 分以上かかったので、種類と数を決める形にした。

## 今のコードの反例

`Current` で `expect 1` にしている性質と、その反例。上の 3 つは仕様の違い（#431 で直す）、下の 4 つは今のコードの不具合で、手元の Postgres 17（Docker の `postgres:17` に、テーブルと制約を作るマイグレーション 001、004〜006、008、009、011 を当てたもの）で 2 つのセッションを使って再現した。

### 仕様の違い（#431）

- **`LimitRespected_cur`**: 今のコードに上限は無い。上限 1 の招待（すでに 1 人が参加）を別の人が受け入れると 2 人目が参加する
- **`UsesCountNewMembers_cur`**: 既にメンバーの人が受け入れると、`ON CONFLICT DO NOTHING` で行は増えないが、`use_count` は増える（`group_pg.go` 172 行目は無条件）。上限 1 の招待を作った本人が開くだけで使い切ってしまう
- **`RevokeStopsJoins_cur`**: 取り消しの API が無い（`main.go` に経路が無く 404）。取り消そうとしたあとも、その招待で参加できる

### 今のコードの不具合

1. **グループの削除と招待の受け入れでデッドロックし、片方が 500 になる**（`NoDeadlock_cur`、`NoServerErrorAccept_cur`、#431）

   ```
   受け入れ  SELECT ... FROM invitations WHERE token = $1 FOR UPDATE      招待の行ロック
   削除      DELETE FROM stock_items WHERE group_id = $1
   削除      DELETE FROM groups WHERE id = $1                             グループの行を取る
             → cascade の DELETE FROM invitations が受け入れの行ロックを待つ
   受け入れ  INSERT INTO group_members ...                                外部キーの確認の KEY SHARE がグループの行を待つ
             → 待ちの輪。Postgres が片方を 40P01（deadlock detected）で止め、ハンドラは 500
   ```

   既にメンバーの人の受け入れでも起きる（`ON CONFLICT` の確認が、cascade で消されかけの `group_members` の行を待つ）。再現では削除の側が 40P01 になり、受け入れが成功してグループは残った。

2. **グループの削除の途中で在庫が追加されると、削除が 500 になる**（`NoServerErrorDelete_cur`、#438）

   ```
   削除      DELETE FROM stock_items WHERE group_id = $1
   追加      RequireGroup を通り、INSERT INTO stock_items をコミット
   削除      DELETE FROM groups WHERE id = $1
             → 文の終わりの NO ACTION の確認が、新しい在庫の行を見つけて 23503。ハンドラは 500
   ```

   READ COMMITTED では 2 文目が新しいスナップショットで確認するので、1 文目のあとにコミットされた行が見える。トランザクションはロールバックされ、グループも在庫も残る。

3. **グループの削除と同時に在庫を追加すると、追加が 500 になる**（`NoServerErrorCreateItem_cur`、#438）

   ```
   追加      RequireGroup を通る
   削除      DELETE FROM stock_items、DELETE FROM groups、COMMIT
   追加      INSERT INTO stock_items → 外部キーの違反（23503）。ハンドラは 23505 だけを扱い 500
   ```

   削除がグループの行を持っているあいだに `INSERT` が来た場合も、外部キーの確認が待ったあとで 23503 になる。

4. **グループの削除と同時に招待を作ると、作成が 500 になる**（`NoServerErrorCreateInv_cur`、#438）。3 と同じ形で、`CreateInvitation` のハンドラはすべてのエラーを 500 にする

どれもデータは壊れない（`RefIntegrity` は成り立つ）が、利用者にはサーバーエラーに見える。直し方は design.md D6（`Target`）。1 は #431（ロックの順序を一緒に直す）、2〜4 は #438 で直す。

## 抽象化の前提

- **自動コミットの文は 1 歩**: `INSERT INTO stock_items` や `INSERT INTO invitations` は、外部キーの確認でグループの行に KEY SHARE を取り、コミットまで持つ。グループの行を削除する文は、それが来る前に終わっているか、KEY SHARE が放されるまで待つ。したがって文全体を、削除の前か、削除のコミットのあと（外部キーの違反）か、の 1 歩にまとめてよい
- **コミットまで見えない書き込み**: `createGroup` は 1 つのトランザクションでコミットまで他から見えないので 1 歩。受け入れの `INSERT` は `PendingMember` に置き、コミットで `members` に入れる。削除の `DELETE FROM stock_items` は `doomed` に置き、コミットで消す（他のトランザクションからはコミットまで見える）
- **行ロック**: グループの行の FOR UPDATE（`DELETE`、`SELECT ... FOR UPDATE`）と KEY SHARE（外部キーの確認、`SELECT ... FOR KEY SHARE`）は衝突し、KEY SHARE どうしは衝突しない。招待の行は FOR UPDATE、`UPDATE`、`DELETE`（cascade）がどれも衝突する。在庫の行は、削除中の行と同じ名前の追加が一意の索引の確認で待つ（`sameNameDoomers`）
- **cascade と NO ACTION は文の終わり**: `DELETE FROM groups` の文の終わりに、`group_members`、`invitations` の cascade と `stock_items` の NO ACTION の確認が動く。Postgres は同じ文の RI トリガーを名前の順（`RI_ConstraintTrigger_a_<OID>` なので、ふつうは外部キーを作った順）に動かすので、005 で先に作った `group_members` の cascade が `invitations` の cascade より先に動く。この順序は、既にメンバーの人の受け入れのデッドロック（不具合 1 の後半）では結果を変える。`group_members` の cascade が先に行を消しかけるので、受け入れの `ON CONFLICT` の確認がそれを待ち、そのあと削除が招待の行ロックで止まって輪ができる。逆の順なら、削除は招待の行ロックで先に止まり、受け入れは待たずにコミットする（モデルの「他のトランザクションがグループの行を持てば待つ」は今の順序を前提にしている）。それ以外では順序は結果を変えない（確認はその時点のコミット済みの在庫を見て、cascade は他が持つ招待の行ロックを待つ）。`group_members` の行は、他のトランザクションが新しく入れた行なら KEY SHARE で先に待つので、cascade で待つのは招待の行だけ。`deleteGroupRow`（グループの行を取る）と `deleteFinish`（cascade、確認、コミット）の 2 歩に分けたのは、そのあいだで受け入れがデッドロックしうるから
- **cascade の行ロックはまとめて待つ**: `deleteGroupCommit` は、グループの招待すべての行ロックを 1 歩でまとめて待つ。実際の cascade は招待の行を 1 つずつ消すので、`Current` で 2 つの招待を別々の受け入れが持つと、実際にはまだ輪ができていない時点で、モデルでは待ちの輪（デッドロック）ができることがある。これは実際より多くの振る舞いを含む過大近似なので、反例が出ないこと（`expect 0`）の検査は損なわない。`expect 1` の反例は招待 1 つで Postgres 17 で再現した（[今のコードの反例](#今のコードの反例)）。`Target` では受け入れがグループの行を先に取るので、削除が招待の行ロックを待つ場面は来ず、この近似は効かない（変異 M15）
- **受け入れの `INSERT` が待つ条件**（`Current`）: 新しい行なら外部キーの確認の KEY SHARE がグループの行を待つ。既にメンバーの行なら KEY SHARE は取らないが、削除がグループの行を持っているときはその cascade が行を消しかけているので、`ON CONFLICT` の確認が待つ。どちらも「他のトランザクションがグループの行を持てば待つ」にまとめた（Postgres 17 で両方とも確かめた）。同じ `(group_id, user_id)` を入れかけている受け入れがいれば、それも待つ（`samePkOthers`）
- **デッドロックの検出**: 待ちの輪ができたら、輪の中の 1 つを 40P01 で止める（`deadlockAbort`）。どれが止まるかは決めない
- **確認と最初の文をまとめた段階**: グループの削除は、owner の確認（`RequireGroup` の読み取り）と最初の文を 1 歩にした。あいだに入って結果を変えられるのは同じグループの別の削除だけで、そのときの応答が 404（実際）か 403（モデル）かが変わるだけで、どちらも 500 ではなくデータも変えない。在庫の追加と招待の作成は、確認と `INSERT` のあいだに削除が入ると 500 になる（不具合 3、4）ので分けた。`Target` の取り消しも、確認と `UPDATE` を分けた
- **時間**: 期限切れは `expire` でいつでも起きる。受け入れの期限の確認はロックの中なので、その前後どちらで期限が切れたかだけが効く
- **上限**: 1〜10 を 1 と 2 に絞った（[コマンドと期待](#コマンドと期待)）

## モデルに入れていないもの

- グループ名の変更（`UpdateGroupName`）、在庫の更新・削除（`tools/wanttobuy-delete` で検査）、`render_timings` への書き込み。どの性質にも関わらない
- アカウントの削除（`auth.users` への cascade）。owner がいなくなる唯一の経路で、仕様の対象外
- Realtime の DELETE のイベント。RLS を通らず、消えた行の id だけが他のグループの購読者にも届く（[権限と RLS](#権限と-rls)）
- 接続断などの、競合以外の理由による 500
- JWT の検証。どのリクエストも正しいユーザーから来るものとした
- 招待の作成の上限の指定（1〜10 の範囲の確認）。モデルの上限はいつも範囲内

## pass が自明でないこと

### 到達できること（CI で検査する `run`）

`Target.als` の `run` は、検査が前提にする場面が実際に起きることを確かめる（どれも `expect 1`）。上限 1 の招待を 2 人が同時に受け入れ、後の人が前の人のロックを待って 409 になる（`TwoAcceptsOneJoins_tgt`）。既にメンバーの人の受け入れのあとも上限 1 の招待で 1 人参加できる（`MemberAcceptKeepsSlot_tgt`）。既にメンバーの人は、上限に達した招待（`MemberAcceptsFullLink_tgt`）や取り消し済みの招待（`MemberAcceptsRevokedLink_tgt`）でも成功する。上限 2 で 2 人参加できる（`LimitTwoAdmitsTwo_tgt`）。取り消しが受け入れのロックを待つ（`RevokeWaitsForAccept_tgt`）。取り消しのあとの受け入れは 410（`RevokedLinkRefused_tgt`）。作った人でも owner でもないメンバーの取り消しは 403（`OthersRevokeRefused_tgt`）。削除が受け入れの KEY SHARE を待ち、両方とも成功する（`DeleteWaitsForAccept_tgt`）。受け入れが削除を待ち、404 になる（`AcceptAfterDelete404_tgt`）。削除と競合した在庫の追加が 404 になる（`CreateItemAfterDelete404_tgt`）。メンバー・招待・在庫のあるグループを削除できる（`DeleteRemovesAll_tgt`）。`Current.als` の `run` 4 つは、受け入れ・期限切れ・削除・在庫の追加の成功の経路が起きることを確かめる。

### 変異（CI では動かさない）

`Target` を一時的に壊し、対応する性質が破れる（反例が出る）ことを確かめた。M8〜M13 の「一般」は、6 種類のリクエストを 1 つずつ・17 歩で検査したもの。

| 変異 | 検査 | 結果（反例の長さ） |
|------|------|------|
| M1 上限の確認を招待のロックの前（グループの行を取る段階）に移す（メンバーでない人だけ） | `LimitRespected_tgt` | 破れる（9 状態）。2 人が両方とも上限の前の `use_count` を読む |
| M2 受け入れで取り消しを確認しない | `RevokeStopsJoins_tgt` | 破れる（7） |
| M3 `INSERT` で行が入らなくても `use_count` を増やす（今のコード） | `UsesCountNewMembers_tgt` | 破れる（9）。同じユーザーが同じグループの 2 つの招待を同時に受け入れ、後の `INSERT` が前の行のコミットを待つ（既にメンバーの人は `S1` で終わるので、この経路でだけ起きる） |
| M4 受け入れでグループの行を先に取らない（今のコードの順序） | `NoServerErrorAccept_tgt` | 破れる（6）。デッドロックで 500 |
| M5 グループの削除でグループの行を先に取らない（今のコード） | `NoServerErrorInsert_tgt` | 破れる（6）。NO ACTION の確認で 500 |
| M6 在庫の追加で 23503 を 500 にする（今のコード） | `NoServerErrorInsert_tgt` | 破れる（6） |
| M7 どのメンバーでも取り消せる | `RevokeByCreatorOrOwner_tgt` | 破れる（3） |
| M8 グループの作成で owner の行を入れない | 一般で `OwnerExists` | 破れる（2） |
| M9 在庫の追加で外部キーを確かめない | 一般で `RefIntegrity` | 破れる（6） |
| M10 招待への cascade を無くす | 一般で `RefIntegrity` | 破れる（4） |
| M11a 013 の前: 公開 API ロールに書き込みの権限がある | `PublicCannotWrite` | 破れる（1） |
| M11b 013 の前: `groups` の RLS が無効（#429） | 一般で `GroupsHidden` | 破れる（1） |
| M12 `group_members` に SELECT のポリシーが無い | 一般で `RequireGroupMatchesRls` | 破れる（1）。007 の副問い合わせが空になり、RLS が自分のグループの在庫も見せない |
| M13 007 の元の `group_members` のポリシー（自分のグループのメンバーの行） | 一般で `RowsSeenByMembersOnly` | 破れる（1）。他のメンバーの行も見える（`RequireGroupMatchesRls` は成り立つ） |
| M14 在庫の追加で名前の重複を確かめない | `UniqueItemNames_tgt` | 破れる（3） |
| M15 グループの削除の cascade が招待の行ロックを待たない | `NoServerErrorAccept_tgt` | 成り立つ。`Target` では受け入れがグループの行の KEY SHARE を先に持つので、削除は受け入れの終わりまでグループの行を取れず、招待の行ロックを待つ場面に来ない。今のコードではこの待ちがデッドロックの片側になる |
| M16 既にメンバーかの確認を、期限切れ・取り消し・上限の確認のあとにする | `MemberAcceptNoop_tgt` | 破れる（3）。既にメンバーの人が期限切れ・取り消し済み・上限に達した招待で 410・409 になる |
| M17 既にメンバーの人の受け入れで `use_count` を増やす | `MemberAcceptNoop_tgt` | 破れる（3） |

変異のスクリプトは残していない。モデルを変えたら、同じ変異を手で入れて確かめ直す。
