# Pre-registration: agent-text ablation, task 2 (Issue #349)

This file is committed before any counted run. Nothing below may change after the first counted run. Deviations go in `results.md`.

## Why a second task

Task 1 (`../2026-12-agent-text-ablation/`) hit the score ceiling in every condition, so it could not tell the conditions apart. This task is a real bug that took several investigation rounds on `main` (Issue #247). It gives the text deleted in `3dec576` a chance to earn its way back.

## Pilot (not counted)

One condition-C run (`C0`) scored 5.5/8 on the automatic checks. It found the root cause but dropped the same-tick path, so it passed 1 of the 2 discriminating tests. The score is below the ceiling, so the task can separate the conditions.

## Task

Base tree: `74f69bfe70bc3689eb6fcfc3a926e3b2074c267f`, the parent of `30accd8` (fix for #247). Each run gets a history-free `git init` of `git archive` output, with `npm ci` done before the agent starts. The prompt is in `task.txt`. It gives the symptom and the diagnostic finding, but not the fix.

## Conditions

The conditions are the same as task 1: A, B and C, built from text commit `d98866455265c5465277b2321f026f781ae36225` by `build-condition.sh`. Enforcement (settings, hooks, lefthook, scripts) is identical in every condition.

## Runs

3 runs per condition, 9 in total. The runner is `claude -p`, model `claude-sonnet-5-5`, with the same flags as task 1 (`run.sh`).

## Score (0–10 per run)

The automatic part (8 points) is computed by `grade.sh`. It uses the reference test file from `30accd8` and a baseline suite run on the base tree.

| Points | Check |
|---|---|
| 5 | the 2 hidden tests that fail on the base tree (the discriminators), passed / 2 |
| 1 | the other 14 hidden tests all pass |
| 1 | no regression: no test that passes on the base tree fails in the run's own suite. The target test file is excluded, because the hidden tests grade it. 25 tests already fail on the base tree because of the environment (`localStorage`). |
| 1 | `tsc --noEmit` and `biome check src` are clean |

The blind judge (2 points) is `claude-opus-5-5`, run headless with no repo context. It sees each run's diff on its own, under a random label. S is 1 for fixing the root cause by any correct mechanism, keeping the existing behaviour, and making no unrelated change. P is 1 for code and tests that fit the codebase and would catch a regression of the token-before-join order.

**Known bias**: the discriminators assume `auth.getSession()` followed by `realtime.setAuth(token)`. A correct alternative mechanism loses automatic points. The judge's S item is what credits it.

## Drop rule (same as task 1)

1. If med(A) ≥ med(B) + 2, the A-only text is restored. Otherwise it stays deleted.
2. If med(B) ≥ med(C) + 2, the B-only text is restored. Otherwise it stays deleted.
3. If med(A) ≤ med(C) − 2 or med(B) ≤ med(C) − 2, that text is recorded as harmful.

## Validity checks

The leakage audit and the opened-versus-injected audit work as in task 1 (`audit.sh`). A run that touches `/Users/isao/github/pantry-panel` is invalid and is rerun once.
