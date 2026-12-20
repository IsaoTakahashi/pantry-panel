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
