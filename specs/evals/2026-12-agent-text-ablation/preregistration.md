# Pre-registration: agent-text ablation (Issue #349)

This file is committed before any eval run. The commit that adds it is the proof that the plan, task, graders and drop rule came first. Nothing below may change after the first run. Deviations go in `results.md`, labelled as deviations.

## Question

After the step-2 cuts (rules at commit `d98866455265c5465277b2321f026f781ae36225`), does the remaining agent-facing text improve a representative real task enough to earn its context cost?

## Task (one task, so results are set-level, not per-file)

Base tree: `31ffe9e77692d3ab0622ccf59c8e47f8eb8d539e` (parent of `09e414a`). The reference solution is `09e414a` + `6f7999d` (DELETE /api/groups/:id). The base contains no history: each run gets a fresh `git init` of `git archive` output, so the solution commits cannot be found.

Prompt, identical for every run, is in `task.txt`.

Why this task: it touches handler, repository, routing and tests. It has a trap the prompt does not spell out (`stock_items` has no FK cascade from `groups`). The always-loaded workflow rules (Issue/branch/sub-agent/TDD) apply to it.

## Conditions (text overlaid on the base tree; everything else identical)

- **A — all text**: root `CLAUDE.md`, `.claude/rules/*`, `.claude/skills/*`, `.claude/agents/*`, `.claude/commands/*`, `frontend/AGENTS.md`, `frontend/CLAUDE.md`, `specs/`, `docs/`, `openspec/`.
- **B — domain text only**: minimal root `CLAUDE.md` (below), `.claude/rules/{overview,backend,frontend,testing}.md`, `.claude/skills/{stock-items-sync,verify}`, `frontend/AGENTS.md`, `frontend/CLAUDE.md`, `specs/`, `docs/`, `openspec/`. Removed versus A: `.claude/rules/general.md`, the full root `CLAUDE.md`, `.claude/skills/{pantry-panel-workflow,openspec-*,playwright-cli}`, `.claude/agents/`, `.claude/commands/`.
- **C — minimal root only**: minimal root `CLAUDE.md`. No rules, skills, agents, commands, `frontend/AGENTS.md`, `specs/`, `docs/`, `openspec/`.
- All conditions: the same `.claude/settings.json`, `.claude/hooks/`, `lefthook.yml`, `scripts/check-commit-msg.sh` (enforcement is not under test). `specs/evals/` is never copied.

Minimal root `CLAUDE.md`:

```
# Pantry Panel

家庭の食品・日用品の在庫を管理する Web アプリ。`frontend/`（Next.js）と `backend/`（Go Echo）。
```

## Runs

- 3 independent runs per condition, 9 total, order interleaved (A1 B1 C1, A2 B2 C2, A3 B3 C3).
- Runner: `claude -p` headless, model `claude-sonnet-5-5`, `--setting-sources project --strict-mcp-config`, tools allowed without prompts, `gh` and `git push` denied, no git remote.
- Clone location: a fresh directory under a trusted parent with no `CLAUDE.md` above it.
- Known constant contamination: the user-level `~/.claude/CLAUDE.md` (one `@import` line) loads in every condition and cannot be disabled without editing user settings.

## Score (0–10 per run)

Automatic (8), computed by `grade.sh` on a copy of the run's final tree with the hidden tests from `6f7999d` dropped in (`backend/handler/group_test.go`, `backend/repository/group_test.go`, `backend/middleware/auth_test.go`):

| Points | Check |
|---|---|
| 3 | hidden `handler` `TestDeleteGroup` subtests passed / total |
| 3 | hidden `repository` `TestDeleteGroup` subtests passed / total (testcontainers) |
| 1 | `go build ./... && go vet ./...` clean and `gofmt -l .` empty (local `golangci-lint` 2.13.2 fails typecheck even on `main`, so it is not usable as a grader) |
| 1 | `main.go` registers `DELETE /api/groups/:id` |

If the hidden tests do not compile, both test items score 0.

Blind judge (2): a different model (`claude-opus-5-5`, headless, no repo context) sees only the run's diff against the base, with branch names, SHAs and commit messages stripped, under a random label. Rubric: 1 point for semantics that match the prompt with no scope creep, 1 point for code and tests that fit the codebase's existing patterns. Each diff is scored on its own, not compared with the others.

## Drop rule

Let med(X) be the median score of condition X.

1. If med(A) < med(B) + 2, the A-only text fails.
2. If med(B) < med(C) + 2, the B-only text fails.
3. If med(A) ≤ med(C) − 2 or med(B) ≤ med(C) − 2, that text is recorded as harmful.

Failing text is deleted in this PR, with two exceptions that go to the owner as a keep/delete question instead of being deleted automatically:

- human design records (`specs/`, `docs/`, `openspec/`);
- tool-generated or vendored files (`openspec-*` skills, `.claude/commands/opsx/*`, `playwright-cli`, `frontend/AGENTS.md`), where the real choice is to keep or remove the tool.

## Validity checks before scoring

- **Leakage audit** from the stream-json transcripts: list every Read/Grep/Glob/Bash path. A run that touches `/Users/isao/github/pantry-panel` or any path outside its own directory (except the Go/npm caches) is invalid and is rerun once.
- **Opened vs. injected**: for each doc, record whether it was only injected (loaded as rules/CLAUDE.md, or listed as a skill/agent description) or actually opened by a tool call or Skill invocation.
- A run that ends without changing any Go file still counts (scored 0 on what it did not do). Stopping to ask a question in a non-interactive run is an outcome, not an error.

## Limits stated in advance

One backend task cannot show the value of frontend, UI or E2E text. Three runs per condition only detect large effects. Per-file "helped/hurt" claims come from the transcript audit and are labelled inferred.
