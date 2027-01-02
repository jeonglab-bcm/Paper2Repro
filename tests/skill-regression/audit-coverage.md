# Fossil #127: audit coverage inventory (incomplete)

Finding descriptions are from the linked 23 Nov follow-ups (fossil
[#125](https://github.com/jeonglab-bcm/fossil/issues/125),
[#128](https://github.com/jeonglab-bcm/fossil/issues/128)–[#134](https://github.com/jeonglab-bcm/fossil/issues/134)).
Exact fossil-side paths below refer to the inspected fossil revision `536c05ae`;
they are not executed by Paper2Repro CI. Partial or external checks are not
counted as complete local coverage. A missing check or bad-case proof is a gap.

| Finding | Status | Existing check | Bad-case test | Scope / remaining gap |
| --- | --- | --- | --- | --- |
| A1 | gap | `check_results.py::noise_band`, `apply_claims`, `apply_review` | `test_paper2repro.py`: `more than three samples`, `claim_open`, `review without a reason`; `test_historical_reviews.py::test_each_historical_override` | Automatic agreement is not demonstrated for all historical noise/dependency decisions. Review exception routing and bulk approval are not enforced here. |
| A2 | covered | `skills/paper2agent/paper2repro/scripts/check_results.py::def check_layout(` | `skills/paper2agent/paper2repro/scripts/test_paper2repro.py::panel off the published frame` | Skill checker rejects a bad panel, axes and frame. Fossil deployment coverage is tracked under B4. |
| A3 | gap | Fossil CI image pins exist; no check established that enforces a common digest for every pipeline and the SDK runner | None identified | Some pipelines remain on hosted environments; no image runs in this suite. |
| A4 | gap | Not identified | None identified | The finding text was not available in #127 or the linked follow-ups inspected; need the original audit rather than guessing. |
| A5 | covered | `skills/paper2agent/paper2repro/scripts/check_results.py::def check_checklist(` | `skills/paper2agent/paper2repro/scripts/test_paper2repro.py::0.8.0 open cause without a checklist` | From skill 0.8.0, checks recorded checklist evidence on applicable open and not-attempted items. Does not independently verify that the investigations happened. |
| A6 | gap | `check_results.py::apply_review` checks stored computed verdict and `follows` target; fossil `tools/ready_gate.py::review_problems` checks reasons | `test_paper2repro.py`: `follows naming no item`, `review of a verdict the numbers no longer give`; fossil `tools/test_ready_gate.py`: `reviews` | None of these reconciles every decision posted in a PR review with write-back to its intended item. |
| A7 | gap | Fossil `tools/ready_gate.py::check_body` checks checker Markdown rows are present in the PR body | Fossil `tools/test_ready_gate.py`: `stale body misses a row` (`table_rows` comparison) | External row-level check; not a local end-to-end `check_body` proof, nor an exact diff that rejects extra stale rows. |
| A8 | covered | `skills/paper2agent/paper2repro/scripts/session_ledger.py::def check(` | `skills/paper2agent/paper2repro/scripts/test_paper2repro.py::--check should find the email and the name added by hand` | Skill export masks configured names and recognized personal details; `--check` rejects seeded leaks before commit when invoked. Not a guarantee for all personal data or every commit path. |
| B1 | gap | Fossil `tools/ready_gate.py::ci_state`, `changes_requested`; `.github/workflows/ready-gate.yml` | Fossil `tools/test_ready_gate.py`: `failed`, `changes requested` | External tests do not prove live required checks, current-main enforcement or protection settings. |
| B2 | gap | No general enforcement found for landing new checks with backfills | None identified | Green behavior on existing papers and open PRs is not demonstrated by the local suite. |
| B3 | gap | Fossil `tools/build_index.py`, `tools/check_index_links.py`; `tools/ready_gate.py::shared_tools_with_new_paper` checks shared tools/workflows | Fossil `tools/test_ready_gate.py`: `new paper and a shared tool` tests a narrower restriction | Generated index exists; no verified negative test enforces the full per-paper-only PR scope or forbids shared row edits. |
| B4 | gap | Fossil `.github/workflows/results-check.yml` `find` covers both result paths; its committed-output check still calls `tools/check_results.py` on the nested path | `test_paper2repro.py`: `threshold below a control` tests a narrower threshold check | Discovery does not prove shared-frame enforcement for both layouts. The skill's `field_status` still has the `1e-12` floor, and `verdict_of` does not reject all thresholds above 100%; no complete dotted-key coverage demonstrated. |
| B5 | gap | Fossil `.github/workflows/ready-gate.yml`, `tools/ready_gate.py` | Fossil `tools/test_ready_gate.py`: `pending`, `stale body misses a row`, `reviews` | Component cases only; no verified proof of the full draft-to-ready gate including unresolved AI-review exceptions. |
| B6 | gap | Fossil `tools/ready_gate.py::shared_tools_with_new_paper` | Fossil `tools/test_ready_gate.py`: `new paper and a shared tool`, `new paper and a shared workflow` | Applies to PRs adding a paper, not all paper PRs; does not enforce tests in shared-tool PRs. |

Run `python3 tests/skill-regression/audit_coverage.py --strict` for the
full audit (nonzero while any finding is incomplete). CI runs the same
inventory in baseline mode: missing rows, broken local evidence links and
new gaps fail, but the listed baseline gaps are printed, not passed off
as coverage. The check is an inventory check, not a substitute for running
the negative tests. The workflow separately runs `test_paper2repro.py`.
