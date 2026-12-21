## MODIFIED Requirements

### Requirement: 買いたいリストへのトグル
ユーザーは商品カード上のトグルボタンで wantToBuy 状態を切り替えることができる SHALL。トグルは編集モーダルを開かない MUST。

#### Scenario: トグルボタンが常に表示される
- **WHEN** 商品カードが描画される (wantToBuy の値に関わらず)
- **THEN** カード内にトグルボタンが表示される
- **AND** ボタンの状態が `aria-pressed` 属性で示される (true/false)

#### Scenario: wantToBuy=false のときの視覚状態
- **WHEN** 商品の wantToBuy が false
- **THEN** トグルボタンは控えめな (灰色等) スタイルで表示される
- **AND** `aria-pressed="false"` が設定される

#### Scenario: wantToBuy=true のときの視覚状態
- **WHEN** 商品の wantToBuy が true
- **THEN** トグルボタンは強調 (teal の塗り) スタイルで表示される
- **AND** `aria-pressed="true"` が設定される

#### Scenario: wantToBuy を true にすると先頭に移動する
- **WHEN** ユーザーがトグルボタンをクリックして wantToBuy が false から true になる
- **THEN** `PATCH /api/stock-items/:id` が `{ wantToBuy: true }` で呼ばれる
- **AND** 成功すると、一覧を全件取り直さずに API が返した商品で置き換え、対象商品は sorted_at DESC の並びで先頭に来る

#### Scenario: wantToBuy を false にしても順序は変わらない
- **WHEN** ユーザーがトグルボタンをクリックして wantToBuy が true から false になる
- **THEN** `PATCH /api/stock-items/:id` が `{ wantToBuy: false }` で呼ばれる
- **AND** 成功すると、一覧を全件取り直さずに API が返した商品で置き換え、対象商品の位置は変わらない

#### Scenario: トグルは編集モーダルを開かない
- **WHEN** ユーザーがトグルボタンをクリックする
- **THEN** 編集モーダルは開かない

#### Scenario: トグル成功で削除ボタンの有効/無効が切り替わる
- **WHEN** wantToBuy が false から true に切り替わる
- **THEN** 削除ボタンが disabled になる

- **WHEN** wantToBuy が true から false に切り替わる
- **THEN** 削除ボタンが enabled に戻る
#### Scenario: トグルの失敗は対象の商品だけをもとに戻す
- **WHEN** ユーザーがトグルボタンをクリックし、`PATCH /api/stock-items/:id` が失敗する
- **AND** その間に Realtime の再取得で他の商品の変更が一覧に反映されている
- **THEN** 対象商品の wantToBuy だけが押す前の値に戻る
- **AND** 他の商品の変更は一覧に残る

#### Scenario: トグルの失敗のあと、一覧を取り直してサーバーの値で落ち着く
- **WHEN** ユーザーがトグルボタンをクリックし、`PATCH /api/stock-items/:id` が失敗する
- **THEN** 対象商品の wantToBuy は押す前の値に戻る
- **AND** 続けて一覧が 1 回取り直され、その結果で一覧が置き換わる
- **AND** PATCH の保留中に別の端末が同じ商品を切り替えていた場合や、PATCH がサーバーでは成功していた場合も、一覧はサーバーの値で落ち着く

#### Scenario: トグルの失敗のあとの取り直しが失敗しても、書き戻した一覧が残る
- **WHEN** トグルの PATCH が失敗し、続く一覧の取り直しも失敗する
- **THEN** 対象商品の wantToBuy は押す前の値のまま残り、他の商品も変わらない
- **AND** 取り直しの失敗は表示されず、トグルの失敗の帯（「買いたいの切り替えに失敗しました」）だけが出る
