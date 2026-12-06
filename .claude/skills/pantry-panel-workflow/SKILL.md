---
name: pantry-panel-workflow
description: pantry-panel における機能追加・修正依頼を受けたときに、brainstorming から opsx:propose・opsx:apply・opsx:archive までの設計・変更管理ワークフロー全体と、各フェーズでの test-design / implementation / diff-review agent への委譲先を発火させる。ユーザーが新機能の追加や既存機能の修正を依頼してきたときに使う。
---

`superpowers:*` は repo に含まれない外部プラグイン。未インストールの環境では該当フェーズを手動で同等に進める。委譲先の agent は `.claude/agents/` にある。

## ワークフロー全体の流れ

```
superpowers:brainstorming
        │（要件が曖昧・UIの視覚比較が必要なときのみ。設計が明確なら省略可）
        ▼
opsx:propose  ── 完了後すぐに GitHub Issue + Draft PR を作成する
        │
        ▼
[test-design agent] ── proposal.md の「ユーザーシナリオとテスト設計」セクションを作成 → ユーザーレビュー
        │
        ▼
opsx:apply + [implementation agent]（superpowers:subagent-driven-development 経由で派遣）
        │   各 implementation agent は superpowers:test-driven-development で TDD を実施
        │   commit のたびに push し、PR 上の CI を最新状態に保つ
        ▼
ローカルE2E確認 ── 全タスク完了後・push前に `cd frontend && npx playwright test`
        │   UIコンポーネント（モーダル・アニメーション）変更時は必須。dev server 起動が前提
        ▼
[diff-review agent] ── 変更差分をレビュー → ユーザーが最終確認
        │
        ▼
CI 確認 ── `gh pr checks --watch` で PR 上の CI 結果を確認。失敗があれば調査・修正
        │
        ▼
opsx:archive ── PR マージ前に実施。specs 同期・アーカイブコミットも同じ feature ブランチに含める
        │   (1) proposal.md のユーザーシナリオを関連 spec.md へ昇格
        │   (2) レビューで確定した判断基準を specs/testing-decision-log.md の更新ログに追記
        ▼
      PR マージ
```

## 各ステップの委譲先

| フェーズ | 委譲先 | 補足 |
|---------|--------|------|
| 設計・探索 | `superpowers:brainstorming` | 要件が曖昧・UIの視覚比較が必要なときのみ |
| 変更登録・タスク化 | `opsx:propose` | 完了後すぐに GitHub Issue + Draft PR を作成する |
| テスト設計 | **`test-design` agent** | `.claude/rules/testing.md` のハイブリッドフォーマットに従う |
| 実装 | `opsx:apply` → **`implementation` agent**（`superpowers:subagent-driven-development` で派遣） | 各agentは `superpowers:test-driven-development` に従う |
| ローカルE2E確認 | （agentなし） | `cd frontend && npx playwright test` |
| コードレビュー | **`diff-review` agent** | `superpowers:requesting-code-review` を呼び出す |
| CI 確認 | （agentなし） | `gh pr checks --watch` |
| 完了処理 | `opsx:archive` | PR マージ前。specs 昇格・判断基準ログ追記を含む |
