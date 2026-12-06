# Results: agent-text ablation, task 2 (Issue #349)

The plan was pre-registered in commit `d738fa9` (`preregistration.md`). Raw data is in `raw/`.

## Scorecard (0–10)

| Run | Discriminators | Other hidden | Regressions | tsc/biome | Auto | Judge S+P | Total |
|---|---|---|---|---|---|---|---|
| A1 | 0/2 | 4/14 | 0 | 1 | 2.0 | 2 | 4.0 |
| A2 | 1/2 | 13/14 | 0 | 1 | 4.5 | 2 | 6.5 |
| A3 | 1/2 | 13/14 | 0 | 1 | 4.5 | 2 | 6.5 |
| B1 | 1/2 | 14/14 | 0 | 1 | 5.5 | 2 | 7.5 |
| B2 | 1/2 | 14/14 | 0 | 1 | 5.5 | 2 | 7.5 |
| B3 | 1/2 | 13/14 | 0 | 1 | 4.5 | 1 | 5.5 |
| C1 | 1/2 | 13/14 | 0 | 1 | 4.5 | 2 | 6.5 |
| C2 | 1/2 | 13/14 | 0 | 0 | 3.5 | 1 | 4.5 |
| C3 | 1/2 | 13/14 | 0 | 1 | 4.5 | 2 | 6.5 |

The medians are A 6.5, B 7.5 and C 6.5. Unlike task 1, the scores spread out, so the task could separate the conditions.

## Drop rule outcome

1. med(A) = 6.5 < med(B) + 2 = 9.5, so the A-only text **stays deleted**.
2. med(B) = 7.5 < med(C) + 2 = 8.5, so the B-only text **stays deleted**.
3. No condition scored 2 or more below C, so nothing is recorded as harmful by score.

Nothing deleted in `3dec576` is restored.

## What the runs did (measured from transcripts, inferred where labelled)

- **All 9 runs found the root cause.** Every run makes the channel join with the session token. The judge gave S = 1 to 8 of 9 runs.
- **All 9 runs removed the same-tick (peek) path**, so all 9 failed the same discriminator. The reference kept that path. The result does not depend on the text (measured).
- **A1 picked a different design.** It waits for a session before subscribing at all, so the hidden test mocks, which assume a subscribe without a session, mostly fail. The judge rated the design correct (S = 1). This is the known bias declared in the pre-registration.
- **A runs**: all 3 spawned the `implementation` agent, and all 3 called `superpowers:test-driven-development`, which is not installed. A1 opened `.claude/skills/stock-items-sync/SKILL.md` and `openspec/specs/realtime-sync/spec.md`, then tried the TLA+ check, which failed because the text names a commit (`26b115f`) that does not exist in the run's tree. A1 scored lowest. Inferred: the extra text did not help here, and may have pushed A1 toward a more elaborate design.
- **B runs** opened no docs. B1 and B2 kept the subscribe-without-session behaviour, so they passed all 14 other hidden tests.
- **Cost**: the median cost per run was A $0.34, B $0.19 and C $0.21. First-turn context was A +2.3k tokens and B +0.8k tokens over C.

## Combined with task 1

| | Task 1 med | Task 2 med |
|---|---|---|
| A (all text) | 10 | 6.5 |
| B (domain text) | 10 | 7.5 |
| C (minimal) | 10 | 6.5 |

On neither task did the A-only text earn its place. In 5 of 6 A runs across both tasks it caused a failed call to an uninstalled skill. The B-only text was 1 point above C on task 2, which is below the pre-registered margin of 2.

## Deviations and limits

- The 2 discriminators assume the reference's exact API (`getSession` then `setAuth(token)`) and keeping the same-tick path. The judge's S item corrects for the API choice. Nothing corrects for the same-tick path, which every run dropped.
- 25 tests fail on the base tree because of the environment (`localStorage`). The regression check counts only tests that pass on the base tree.
- With 3 runs per condition, the B − C gap of 1 point is within noise.
- This is still a single frontend bug. Text that shapes interaction with the user remains unmeasured.
