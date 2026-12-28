# stock-items-client-hook Specification

## Purpose
TBD - created by syncing change frontend-best-practice. Update Purpose after archive.

## Requirements

### Requirement: useStockItems フックが state とハンドラを提供する
`useStockItems` フックは、認証情報(accessToken, effectiveGroupId)を受け取り、stock items の state 管理と全 CRUD ハンドラを返す SHALL。`effectiveGroupId` は確定 `activeGroupId` があればそれを、無ければ `speculativeGroupId`(未確定のキャッシュ値)を使う。StockItemsClient の JSX 層はこのフックのみに依存し、API や state を直接参照しない MUST。

#### Scenario: フックが初期 state を返す
- **WHEN** `useStockItems` が初めてレンダリングされる
- **THEN** `items: []`, `loading: true`, `error: null`, 全モーダル開閉フラグ `false` で初期化される

#### Scenario: items が正常取得される
- **WHEN** accessToken と effectiveGroupId(確定値または推測値)が揃っている状態で fetchStockItems が成功する
- **THEN** `items` が取得データで更新され `loading: false` になる

#### Scenario: 確定 groupId でのフェッチが失敗する
- **WHEN** `effectiveGroupId` が確定 `activeGroupId` である状態(推測フェーズを経ていない、または既に確定済み)で fetchStockItems が例外を投げる
- **THEN** `error` にエラーメッセージがセットされ `loading: false` になる

### Requirement: 推測 groupId による先行フェッチと確定後の整合
`useStockItems` は、`accessToken` があり、確定 `activeGroupId` が未確定でも `speculativeGroupId` があればそれを `effectiveGroupId` として先行フェッチを開始する SHALL(`accessToken` が無い間はフェッチしない MUST)。確定 `activeGroupId` が判明した際、`effectiveGroupId` の値が変化した場合のみ再フェッチする MUST。値が変化しない場合(推測値と確定値が一致)は再フェッチしない MUST。

#### Scenario: 推測groupIdでの先行フェッチが確定前に開始される
- **WHEN** accessToken があり `activeGroupId` は未確定だが `speculativeGroupId` が存在する
- **THEN** `speculativeGroupId` を使って fetchStockItems が呼ばれる

#### Scenario: accessTokenが無い間はフェッチしない
- **WHEN** `speculativeGroupId` はあるが `accessToken` がまだ無い(セッション未解決)
- **THEN** fetchStockItems は呼ばれない
- **AND** `accessToken` が判明した時点で(groups の確定を待たず)フェッチが開始される

#### Scenario: 確定値が推測値と一致する場合は再フェッチしない
- **WHEN** 推測groupIdでの先行フェッチが完了した後、groups 取得が完了し確定 `activeGroupId` が推測値と同じ値である
- **THEN** fetchStockItems は再度呼ばれない
- **AND** 先行フェッチで取得した `items` がそのまま表示される

#### Scenario: 確定値が推測値と異なる場合は確定値で再フェッチする
- **WHEN** 推測groupIdでの先行フェッチが完了した後、groups 取得が完了し確定 `activeGroupId` が推測値と異なる
- **THEN** 確定 `activeGroupId` を使って fetchStockItems が再度呼ばれる
- **AND** 最終的に `items` は確定 `activeGroupId` のデータで表示される

#### Scenario: 推測フェーズのフェッチ失敗はerrorに反映しない
- **WHEN** そのフェッチの失敗が処理される時点(応答到着時、ライブに判定)で `activeGroupId` がまだ未確定である(例: 403 で失敗)
- **THEN** `error` state はセットされない
- **AND** 確定 `activeGroupId` でのフェッチ結果を待つ

#### Scenario: 確定後に判明した推測フェーズの失敗はerrorに反映される
- **WHEN** フェッチ開始時点では未確定だったが、その失敗が処理される時点(応答到着時)には `activeGroupId` が既に同じ id で確定している
- **THEN** `error` state に反映される(確定フェッチの失敗と同様に扱う)

#### Scenario: 推測フェーズの失敗が確定後に同じidと判明したら一度だけ再試行する
- **WHEN** `speculativeGroupId` でのフェッチが未確定の間に失敗し(errorには反映されない)、その後 `activeGroupId` が同じ id で確定する
- **THEN** 確定を契機に同じ id で fetchStockItems が一度だけ再試行される
- **AND** 再試行も失敗した場合は(確定済みのため)`error` state にセットされる

#### Scenario: 確定フェッチより先行フェッチの応答が遅れて返っても確定結果が優先される
- **WHEN** 確定 `activeGroupId` でのフェッチが完了した後に、古い推測groupIdでのフェッチの応答が遅れて返る
- **THEN** 古い応答は `items`/`error` state に反映されない

### Requirement: 全 CRUD ハンドラがエラーを error state に反映する
`handleToggleWantToBuy`, `handleConfirmDelete`, `handleImageSelect`, `handleRenameGroup`, `handleCreateNewGroup` は、API 呼び出しが失敗したときに `error` state を変えず、操作ごとのメッセージを `mutationError` state にセットする SHALL。メッセージは次のとおりとする: `handleToggleWantToBuy` は「買いたいの切り替えに失敗しました」、`handleConfirmDelete` は「削除できませんでした」、`handleImageSelect` は「画像を変更できませんでした」、`handleRenameGroup` は「グループ名を変更できませんでした」、`handleCreateNewGroup` は「グループを作成できませんでした」。これらのハンドラは成功時に `mutationError` を null に戻す MUST。`dismissMutationError` は `mutationError` を null に戻す MUST。`effectiveGroupId` が変わったら `mutationError` を null に戻す MUST。一覧の取得の成功は `mutationError` を変えない MUST。`handleCreate` と `handleSave` は失敗を `error` state にせず呼び出し元（作成モーダル・編集モーダル）へ投げる MUST。ただし `handleCreate` で商品の作成が成功し、続く画像の更新だけが失敗したときは、投げずに `mutationError` に「商品は追加しましたが、画像を設定できませんでした」をセットする MUST。`handleSave` は成功時に `setError(null)` でエラーをクリアする MUST。

#### Scenario: handleCreate が API エラーで error をセットする
- **WHEN** `handleCreate` が呼ばれ、`createStockItem` が例外を投げる
- **THEN** 例外が呼び出し元に投げられる
- **AND** `items` は変化しない

#### Scenario: handleCreate が成功後に error をクリアする
- **WHEN** `handleCreate` が呼ばれ、`createStockItem` が成功する
- **THEN** 一覧を全件取り直さずに、API が返した商品が `sortedAt` 降順の位置で `items` に加わる

#### Scenario: handleToggleWantToBuy が API エラーで楽観的更新を戻す
- **WHEN** `handleToggleWantToBuy` が呼ばれ、`updateStockItem` が例外を投げる
- **THEN** 楽観的に変更した商品の wantToBuy だけが元の値に戻される
- **AND** その間に `items` に反映された他の商品の変更は残る
- **AND** `mutationError` に「買いたいの切り替えに失敗しました」がセットされる
- **AND** `error` は変化しない

#### Scenario: handleConfirmDelete が API エラーで error をセットする
- **WHEN** `handleConfirmDelete` が呼ばれ、`deleteStockItem` が例外を投げる
- **THEN** `mutationError` に「削除できませんでした」がセットされる
- **AND** `error` は変化しない
- **AND** 削除しようとした商品は `items` に残る

#### Scenario: 変更の成功で mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** 5 つのハンドラのいずれかが呼ばれ、API 呼び出しが成功する
- **THEN** `mutationError` は null になる

#### Scenario: dismissMutationError で mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** `dismissMutationError` が呼ばれる
- **THEN** `mutationError` は null になる

#### Scenario: グループを切り替えると mutationError が消える
- **GIVEN** `mutationError` がセットされている
- **WHEN** `effectiveGroupId` が別のグループに変わる
- **THEN** `mutationError` は null になる

#### Scenario: 一覧の取得の成功では mutationError は消えない
- **GIVEN** `mutationError` がセットされている
- **WHEN** Realtime の通知などで一覧を取り直し、取得が成功する
- **THEN** `mutationError` は変化しない

#### Scenario: handleSave が API エラーを呼び出し元に投げる
- **WHEN** `handleSave` が呼ばれ、`updateStockItem` が例外を投げる
- **THEN** 例外が呼び出し元に投げられる
- **AND** `error` state はセットされない
- **AND** `items` は変化しない

### Requirement: 削除確認フローが confirmDeleteItem state で管理される
`window.confirm` の代わりに `confirmDeleteItem: StockItem | null` state を使用する SHALL。`handleDelete(item)` は state をセットするだけで削除を実行せず、`handleConfirmDelete()` が実際の削除を行う MUST。

#### Scenario: handleDelete を呼ぶと confirmDeleteItem がセットされる
- **WHEN** `handleDelete(item)` が呼ばれる
- **THEN** `confirmDeleteItem` に該当の item がセットされる
- **AND** 削除 API は呼ばれない

#### Scenario: handleConfirmDelete を呼ぶと削除が実行される
- **WHEN** `handleConfirmDelete()` が呼ばれる
- **THEN** `deleteStockItem` API が呼ばれる
- **AND** 成功後に `confirmDeleteItem` が `null` にリセットされる
- **AND** 一覧を全件取り直さずに、削除した商品が `items` から取り除かれる

### Requirement: 変更の成功は応答で一覧に反映し、取得との順序を守る
`handleCreate`・`handleSave`・`handleToggleWantToBuy`・`handleConfirmDelete`・`handleImageSelect` は、API が成功したら `fetchStockItems` を呼ばず、API の応答（作成・更新した商品、削除なら対象の id）で `items` を書き換える MUST。`items` は `sortedAt` の降順（時刻として比較）を保つ MUST。手元の書き換えは、一覧の取得（初回・Realtime の再取得・古い表示時の取得）と同じ順序の基準に乗る MUST。書き換えより前に始めた取得の応答は、後から届いても `items` に反映しない MUST。変更 API を呼んでから応答で書き換えるまでの間に一覧の取得が反映されていた場合は、書き換えのあとに一覧を取り直す MUST（応答の行は自分の書き込みの時点の行で、その取得が運んだより新しい書き込みを消しうるため）。自分の変更の書き換えはこの判定に数えない MUST。

#### Scenario: 書き換えより前に始めた取得の応答は捨てる
- **WHEN** Realtime の再取得が始まったあとに商品を作成し、作成した商品が `items` に加わる
- **AND** その後で、作成前に始めた再取得の応答（作成した商品を含まない一覧）が届く
- **THEN** その応答は `items` に反映されず、作成した商品は一覧に残る

#### Scenario: 書き換えと重なった取得があれば取り直して他の端末の変更を失わない
- **WHEN** 他の端末の変更による Realtime の再取得が始まり、その応答が届く前に自分の変更が成功して `items` を書き換える
- **THEN** 書き換えのあとに一覧が取り直され、他の端末の変更と自分の変更の両方が `items` に反映される
- **AND** 重なった取得がなければ取り直さない

#### Scenario: 書き換えのあとに始めた取得の応答は反映する
- **WHEN** 商品を作成して `items` に加わったあと、Realtime の通知で再取得が始まる
- **THEN** その応答で `items` が置き換わる

#### Scenario: 変更の途中でグループが切り替わったら書き換えない
- **WHEN** 商品の変更 API を呼んでいる間に `effectiveGroupId` が別のグループに変わる
- **AND** その後で変更 API が成功する
- **THEN** 切り替え後のグループの `items` は書き換えられない

#### Scenario: 画像付きの作成で画像の更新だけが失敗しても作成した商品は加わる
- **WHEN** 画像付きで `handleCreate` を呼び、商品の作成は成功し、続く画像の更新が失敗する
- **THEN** 作成された商品（画像なし）が `items` に加わる
- **AND** `handleCreate` は例外を投げずに終わる（作成モーダルは閉じる）
- **AND** `mutationError` に「商品は追加しましたが、画像を設定できませんでした」がセットされる

#### Scenario: 応答を待つ間に取得が反映されていたら取り直す
- **WHEN** 商品の保存（または作成・画像の変更・買いたいの切り替え・削除。削除の応答は id だけだが、同じく取り直す）の API を呼んでいる間に、Realtime の通知による取得が他の端末の同じ商品への変更を読んで `items` に反映される
- **AND** その後で自分の API の応答が届き、応答の行で `items` が書き換わる
- **THEN** 書き換えのあとに一覧が取り直され、他の端末の変更と自分の変更の両方が `items` に反映される

#### Scenario: 作成の応答を待つ間に他の端末が消した商品は戻らない
- **WHEN** 商品を作成する API を呼んでいる間に、他の端末がその商品を消し、その後の取得が `items` に反映される
- **AND** その後で作成の応答が届く
- **THEN** 書き換えのあとに一覧が取り直され、消された商品は `items` に残らない

#### Scenario: 切り替えの保留中に取得が反映されていたら、成功後に取り直して他の端末の切り替えを出す
- **WHEN** 買いたいの切り替えの API を呼んでいる間に、他の端末が同じ商品の買いたいを戻し、その変更を読んだ取得が `items` に反映される（保留中は押した後の値で上書きされ、他の端末の値は見えない）
- **AND** その後で切り替えの応答が届く
- **THEN** 書き換えのあとに一覧が取り直され、取り直しの応答は保留が終わったあとに反映されて、その商品の `wantToBuy` は他の端末の値になる

#### Scenario: 応答を待つ間に取得が反映されていなければ取り直さない
- **WHEN** 商品の変更 API を呼んでいる間に、一覧の取得が反映されず、応答の時点で進行中の取得も無い
- **THEN** 応答で `items` を書き換え、一覧は取り直さない
- **AND** 続けて別の商品の買いたいを切り替え、応答が重なっても、取得が反映されていなければ取り直さない

### Requirement: 古い一覧を表示中の変更は全件を取り直して反映する
古い一覧を表示している間（「◯分前の在庫・更新中」の印が出ている間）に変更 API が成功した場合、`useStockItems` は変更 API の応答をすぐ `items` に反映し（印は残す）、そのうえで一覧を全件取り直し、その結果で `items` を置き換えて印を消す MUST。この取り直しは一覧の取得と同じ順序の基準に乗る MUST。変更 API が成功していれば、取り直しの成否に関わらず、その操作は成功として扱う MUST（`mutationError` に失敗のメッセージを出さない、切り替えた値を押す前に戻さない、作成・編集のモーダルに失敗を投げない）。取り直しの失敗は古い一覧の表示中の取得の失敗として扱い、圏外なら一覧と印を残し、認証・所属の拒否なら「最新の取得が拒否されたら保存済みの一覧を消す」（`stock-items-cached-display`）に従う MUST。ただし、変更より前に始めた取得（マウント時の取得など）が変更の後に届いた場合は、今までどおりその応答を反映して印を消す。その応答が変更前の状態を読んでいれば、次の取得まで変更が画面に出ないことがある（サーバーの状態は正しい）。

#### Scenario: 印が出ている間に削除する
- **WHEN** 古い一覧と印が表示されている間に商品を削除し、API が成功する
- **THEN** 一覧が全件取り直され、その結果で `items` が置き換わる
- **AND** 印が消える

#### Scenario: 印が出ている間の変更の後、取り直しが圏外で失敗する
- **WHEN** 古い一覧と印が表示されている間に、買いたいの切り替え・削除・画像の変更・編集・作成のいずれかを行い、変更 API は成功し、続く全件の取り直しが通信エラーで失敗する
- **THEN** 変更 API の応答が `items` に反映されたまま（切り替えた値は戻らない、削除した商品は消えたまま、作成した商品は加わったまま）、印も残る
- **AND** `mutationError` に失敗のメッセージは出ず、作成・編集のモーダルにも失敗は投げられない
- **AND** その後に、変更より前に始めた取得が変更前の状態で届いた場合は、今までどおりその一覧を反映して印を消す（次の取得まで変更は画面に出ない）

#### Scenario: 印が出ている間の変更の後、取り直しが 403 になる
- **WHEN** 古い一覧と印が表示されている間に変更 API が成功し、続く全件の取り直しが 403 になる
- **THEN** 変更の失敗のメッセージは出ず、保存済みの一覧が消えて `onAccessDenied(403)` が呼ばれる
