# branch-pr-workflow Specification

## Purpose
TBD - created by archiving change require-branch-pr-for-all-changes. Update Purpose after archive.
## Requirements
### Requirement: All changes go through branch and PR
ドキュメント変更を含むプロジェクトへのすべての変更は、ブランチを切り、PR を通じて main にマージしなければならない（SHALL）。main への直接 push は原則禁止とする。

#### Scenario: Documentation change
- **WHEN** 開発者がドキュメント（`general.md` 等）を変更する
- **THEN** ブランチを作成し、PR を経由して main にマージする

#### Scenario: Feature or bugfix change
- **WHEN** 開発者がコードを変更する
- **THEN** ブランチを作成し、PR を経由して main にマージする

#### Scenario: Branch naming
- **WHEN** ブランチを作成する
- **THEN** `{issue番号}-{概要}` の形式のブランチ名を使用する（例: `4-stock-item-crud`）

### Requirement: ブランチ・PR・コミットメッセージの規則を hook で機械的に強制する
Claude Code セッション内の `git commit` と `gh pr create` は、`PreToolUse` hook（`.claude/hooks/git-guard.sh`）によって検査されなければならない（SHALL）。コミットメッセージは lefthook の `commit-msg`（`scripts/check-commit-msg.sh`）で検査する。

#### Scenario: 規則外のブランチでのcommit試行
- **WHEN** Claude Codeが`{issue番号}-{概要}`形式でないブランチ（`main`を含む）上で`git commit`を実行しようとする
- **THEN** hookがexit code 2でコマンドを拒否し、Issueを作ってからブランチを切るよう促す

#### Scenario: 存在しないIssue番号のブランチ
- **WHEN** ブランチの番号が`0`、または`gh issue view`で「見つからない」と確定する番号である
- **THEN** hookがexit code 2でコマンドを拒否する（`gh`が使えない・ネットワークに届かない場合はfail-open）

#### Scenario: Closes記載のないPR作成
- **WHEN** Claude Codeが本文に`Closes #N`を含まない`gh pr create`を実行しようとする（`--body-file`指定時は対象外）
- **THEN** hookがexit code 2でコマンドを拒否する

#### Scenario: コミットメッセージの形式
- **WHEN** 件名が100文字を超える、または非ASCII文字を含むコミットを作ろうとする（Merge/Revert/fixup!/squash!は対象外）
- **THEN** `commit-msg` hookがコミットを拒否する

#### Scenario: hookが判定不能な場合はfail-openする
- **WHEN** hookがコマンドの解析やブランチ名の取得に失敗する（jqのパースエラー、gitリポジトリ外、detached HEAD等）、または対象コマンドを含まない
- **THEN** hookはexit code 0でコマンドの実行を許可し、無関係な`Bash`コマンドをブロックしない

### Requirement: ブランチ名・Closes記載をCIでadvisoryチェックする
`.github/workflows/harness-check.yml` はPRイベントで動作し、ブランチ名が`{issue番号}-{概要}`形式（`^[0-9]+-[a-z0-9-]+$`）か、PR本文に`Closes #N`が含まれるか、PRのコミットに`debug:`コミット（またはそのrevert）が含まれないかを検証しなければならない（SHALL）。違反があってもjob自体は成功として扱い、PRへの警告コメントのみ行う（advisory）。

#### Scenario: 命名規則に違反するブランチ
- **WHEN** PRのheadブランチ名が`{issue番号}-{概要}`形式に一致しない
- **THEN** `harness-check.yml`はPRに警告コメントを残すが、job自体はfailさせずマージをブロックしない

#### Scenario: Closes記載がないPR
- **WHEN** PR本文に`Closes #N`が含まれない
- **THEN** `harness-check.yml`はPRに警告コメントを残すが、job自体はfailさせずマージをブロックしない

### Requirement: 調査用の一時コミットは本線に乗せない
原因調査中に作成したデバッグ用の一時的な変更（例: `debug:`プレフィックスのコミット）は、原因特定後にまとめてコミットし、調査目的の一時コミットをそのままpushしてrevertする運用は避けなければならない（SHALL）。

#### Scenario: デバッグ調査中の変更
- **WHEN** バグの原因調査のためにログ追加等の一時的な変更を加える
- **THEN** 原因特定後、調査用の変更は元に戻すか本来の修正に統合し、`debug:`コミット→`revert`コミットのペアを本線の履歴に残さない
- **AND** `harness-check.yml`は`debug:`コミットを含むPRに警告コメントを残す
