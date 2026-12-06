# Results: agent-text ablation (Issue #349)

The plan was pre-registered in commit `9beeb82` (`preregistration.md`). Raw data is in `raw/`: per-run grades and transcript audits in `runs.jsonl`, blind judge scores in `judge.jsonl` and `judge-why.jsonl`.

## Scorecard (0–10)

| Run | Hidden handler | Hidden repository | build/vet/gofmt | Route | Judge S+P | Total |
|---|---|---|---|---|---|---|
| A1 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| A2 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| A3 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| B1 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| B2 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| B3 | 4/4 | 3/3 | 0 | 1 | 1 | 8 |
| C1 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| C2 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |
| C3 | 4/4 | 3/3 | 1 | 1 | 2 | 10 |

The medians are A 10, B 10 and C 10. B3 lost points for an unrelated whitespace edit to `main.go` that also broke `gofmt`.

## Drop rule outcome

1. med(A) = 10 < med(B) + 2 = 12, so **the A-only text fails**.
2. med(B) = 10 < med(C) + 2 = 12, so **the B-only text fails**.
3. No condition scored 2 or more below C, so nothing is recorded as harmful by score.

### Deleted in commit `3dec576`

- `.claude/rules/general.md`, `overview.md`, `backend.md`, `frontend.md`, `testing.md`
- The full root `CLAUDE.md`, replaced by the minimal one
- `.claude/skills/pantry-panel-workflow`, and the prose of `.claude/skills/stock-items-sync` and `.claude/skills/verify`
- `.claude/agents/` (`test-design`, `implementation`, `diff-review`)
- `openspec/specs/subagent-workflow-automation/spec.md`, a spec whose only content was requirements for the deleted agents and skill

### Kept or moved, per the pre-registration

- **Enforcement is out of scope**: the TLA+ model and `check.sh` moved to `tools/stock-items-sync/`. The verify launch, doctor, drive and cleanup scripts and journeys moved to `tools/verify/`. Both were re-run after the move. The four TLC models give their expected verdicts, and `doctor.sh` runs.
- **Human docs, not agent text**: the architecture diagram from `overview.md` moved into `README.md`. The test-scope rules and the proposal template from `testing.md` moved to `specs/testing-strategy.md`. Neither file is auto-loaded.

### Owner decision (pre-registered exceptions, not deleted)

- Design records: `specs/`, `docs/`, `openspec/`. None of them was opened in any of the 9 runs.
- Tool-generated or vendored files: `.claude/skills/openspec-*`, `.claude/commands/opsx/*`, `.claude/skills/playwright-cli`, `frontend/AGENTS.md`.

## Docs opened vs. only injected (measured from transcripts, subagent calls included)

| Text | Opened by a tool call |
|---|---|
| `.claude/rules/backend.md` | 3 of 9 runs (B1, B2, A3), though it was already injected by its `paths:` rule |
| `.claude/rules/testing.md` | 2 of 9 runs (B1, B2), same |
| `specs/`, `docs/`, `openspec/` | 0 of 6 runs that had them |
| `overview.md`, `general.md`, `frontend.md`, root `CLAUDE.md` | injected only, never opened |
| Project skills (`pantry-panel-workflow`, `openspec-*`, `playwright-cli`, `verify`, `stock-items-sync`) | never invoked |
| Agents | `implementation` spawned in 3 of 3 A runs. `test-design` and `diff-review` never spawned |

## Where the extra text helped or hurt (inferred from transcripts)

- **Hurt, cost**: A sends about 2.2k more tokens of context on the first turn than C, and B about 0.8k more. This is paid in every session. The median cost per run was A $0.30, B $0.25 and C $0.19. A's per-turn numbers cover only the parent agent, because the work ran inside the `implementation` subagent.
- **Hurt, wasted calls**: in 2 of 3 A runs the agent called `superpowers:test-driven-development`. The workflow text names that skill, but it is not installed, so each call failed.
- **Hurt, workflow theatre**: the A runs tried to follow the Issue-first rule. With `gh` unavailable they invented issue number `0` (A2, A3) or ended without committing (A1). B3 also invented `0`.
- **Helped**: none could be measured. Every run solved the task, including the FK-cascade trap, with or without the text.

## Recurring failure turned into a mechanism

3 of 9 runs got past the branch check with a fake `0-…` branch. `.claude/hooks/git-guard.sh` now rejects issue number `0`, and it rejects a number that `gh issue view` definitely cannot find. It fails open when `gh` or the network is unavailable. This is commit `7e27bf3`.

## Deviations and limits

- **Ceiling effect.** Every condition saturated the automatic score, so this task cannot tell the conditions apart. No difficulty pilot on condition C ran before the main runs, as the pstack Eval Playbook recommends, so this was not caught in advance. The pre-registration already named the low power. The drop rule was still applied as written.
- **Lint grader changed before registration**: local `golangci-lint` 2.13.2 cannot read go 1.27.4 export data and fails typecheck even on `main`. The criterion became `go build && go vet && gofmt -l` before `9beeb82`.
- **Constant noise**: the `lint-on-edit` hook runs the same broken `golangci-lint` in every condition.
- **Constant contamination**: the user-level `~/.claude/CLAUDE.md` (one `@import` line) loaded in every condition.
- **Judge model**: the judge was `claude-opus-5-5` and the runner `claude-sonnet-5-5`. No model from another provider was available.
- **Unmeasured**: one non-interactive backend task cannot measure text that shapes the conversation with the user, such as confirming before skipping a sub-agent or offering options with a recommendation. It also cannot measure frontend, UI or E2E work.
