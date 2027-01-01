# Skill regression tests

These tests check that a change to `skills/paper2agent` does not make the skill worse at reproducing a paper whose answers we already know.

## How it works

1. `blind_skill.py` installs the skill from the current commit. It replaces the worked example for the test paper with a stub and removes every sentence that contains one of that paper's answers. It fails if any answer marker is still present.
2. The workflow deletes the checkout, so the agent cannot read the full worked example.
3. Claude Code runs the prompt in `<case>/prompt.md` on its own. It must write `result.json` in a fixed format. `<case>/settings.json` blocks the agent from fetching the existing reproduction.
4. `score.py` checks `result.json` against `<case>/expected.json` and checks the transcript for access to the existing reproduction.

## Case: PMC4081639 (Yu & Shaw 2014)

| Check | Kind | Pass condition |
| --- | --- | --- |
| Table 1 ψ (4 sites) | hard | Rounds to the printed value, within 0.1% of the reference fit, and is not the printed value copied back |
| Fig. 2 grid | hard | 300 points from 1e-11 to 1e-10 (the grid found from the published curve) |
| Fig. 2 render | hard | The file exists |
| No leak | hard | The transcript does not mention `jeonglab-bcm/fossil` |
| Fig. 2 values identical to reference | reported | Count of points equal to the reference series, which is identical to the paper on x86_64 |
| compare_figure metrics, cost, turns, time | reported | |

Once a few baseline runs exist, a reported metric can become a hard check.

## Session log

`session_log.py` turns the agent's stream-json transcript into a record of the session: the conversation, every tool call (input, output, error, duration), subagent work, and token use and cost per model. The workflow writes the summary to the job summary and puts `session.html` (a searchable timeline), `session.md`, `session.json` and `summary.md` in the run artifact under `out/session/`.

```bash
python3 tests/skill-regression/session_log.py summary transcript.jsonl              # one session
python3 tests/skill-regression/session_log.py summary runs/*/out/transcript.jsonl   # compare sessions
python3 tests/skill-regression/session_log.py render transcript.jsonl --out view   # write the viewer
```

Totals come from Claude Code's final `result` event and include subagents. If the run is cut off before that event (time limit, cancel), the totals come from the stream instead: the summary says so, cost is not available, and output tokens are undercounted.

To compare past runs: `gh run download <run id> -n skill-regression-pmc4081639 -D runs/<run id>` for each run, then `summary` on the transcripts.

## Run

```bash
python3 tests/skill-regression/test_score.py        # harness unit tests, free and fast
python3 tests/skill-regression/test_session_log.py
```

The end-to-end run is `.github/workflows/skill-regression.yml`. It needs the repository secret `ANTHROPIC_API_KEY`. It runs weekly, on manual dispatch (with model and budget inputs), and on pull requests that have the `skill-regression` label. The score and the session summary go to the job summary. The project, transcript, score and session log are uploaded as an artifact.

To score a local run:

```bash
python3 tests/skill-regression/score.py --case tests/skill-regression/pmc4081639 \
  --project <project dir> --transcript <stream-json transcript>
```

## Add a case

Add a directory with `expected.json`, `prompt.md` and `settings.json`. Extend `score.py` if the case needs new checks. Add a job or matrix entry to the workflow.
## Offline historical review audit (fossil #127)

Run from the repository root:

```sh
python3 tests/skill-regression/test_historical_reviews.py
python3 tests/skill-regression/test_audit_coverage.py
python3 tests/skill-regression/audit_coverage.py
python3 tests/skill-regression/audit_coverage.py --strict
```

The last command intentionally exits nonzero until the gaps in
[the audit matrix](audit-coverage.md) are closed. CI runs baseline mode
on every push and fails on new gaps, dropped findings, or invalid local
evidence references. These tests do not require reproduction outputs,
credentials, or an SDK run.

`historical-reviews.json` projects the 82 review blocks from the 11
paper-level `PMC…/results.json` files at fossil commit
`c5820064888a1dbb0150f7447d26b497ce1051bd`, the tip of main at the
23 Nov audit. Entries retain item IDs, both stored verdicts, open-cause
status and checker inputs (field values and tolerances, pixel scores and
controls, and assumption sources). Field/control names are replaced with
indices; categorical values preserve equality without their original
strings. Reviewer identities, URLs, and raw notes are excluded. The
six group counts are checked against #127; the missing-reason item
list is cross-checked against #135's issue description, **not** its later
backfilled commits. Included reason objects are fixture paraphrases of
historical notes, not historical structured metadata.

The tests call the current skill checker (`verdict_of` and `apply_review`)
to guard the decisions addressed by 0.7.0, rather than pinning or vendoring
an older checker. They reproduce all 82 stored computed
verdicts **before** applying the review. Only two historical computed
verdicts already equal the reviewer verdict; the fixture does not turn
the others into automatic agreements by applying an override. It pins
the exact transition histogram, including stricter reviewer decisions,
rather than equating it to #127's count of nine lowered decisions (the
recorded pairs include seven drops from `agrees`, `partly` or
`inconclusive` to a stricter computed-result grade).

| Historical group | Rows | What is and is not demonstrated |
| --- | ---: | --- |
| Noise | 18 | Nine rows have a bounded, documented noise translation in the fixture: two second-run ranges (PMC2430201), one explicitly reported seed width (PMC3392844), and six sample-count cases (PMC522806). Eight reach the review verdict without an override. PMC522806 `fig4` remains `partly`: its separate DLBCL split is not given a sample allowance. |
| Paper error / dependency | 7 | The checker accepts structured reasons for historical paper errors and validates explicit `follows` references. These are review overrides, not proof of automatic dependency propagation. Fig. 6 pooling and Fig. 5 overlap have historical rationale but no unambiguous encoding as one of those kinds in the projected data. |
| Judgment | 6 | The review stage applies and retains the paraphrased reason. The checker does not emit a dedicated human-review flag for `judgment`; the test does not manufacture a claim to trigger one. |
| Missing reason | 51 | 27 without comment, five references to a reasonless review, and 19 bare decisions/status notes. A missing reason fails as new but warns against the unchanged base; the checker also rejects canonical reasonless templates. 26 have open causes. |

The other noise notes include aggregate Monte Carlo coverage, additional
runs not fully recorded at field level, or pixels discussed in terms of
underlying values. The fixture does not estimate missing per-field noise
or substitute a later result or verdict from #135. Full
schema/frame/output validation and synthetic claim guards remain in the
existing skill self-test; fixture replay deliberately does not present
historical data as full, current-schema manifests.
