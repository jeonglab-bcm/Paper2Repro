"""Replay the numerical verdict and review-validation stages without paper outputs."""
import copy
import importlib.util
import json
from pathlib import Path
import unittest
from collections import Counter

HERE = Path(__file__).resolve().parent
CHECKER = HERE.parents[1] / "skills/paper2agent/paper2repro/scripts/check_results.py"
spec = importlib.util.spec_from_file_location("check_results", CHECKER)
checker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(checker)


class HistoricalReviews(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.papers = json.loads((HERE / "historical-reviews.json").read_text())

    def test_inventory(self):
        rows = [row for paper in self.papers.values() for row in paper["reviews"]]
        self.assertEqual(len(self.papers), 11)
        self.assertEqual(Counter(r["group"] for r in rows), {
            "noise": 18, "dependent": 7, "judgment": 6,
            "without_comment": 27, "empty_reference": 5, "bare_decision": 19,
        })
        self.assertEqual(len(rows), 82)
        self.assertEqual(sum(r.get("open", False) for r in rows
                             if r["group"] in MISSING), 26)
        self.assertEqual(Counter((r["computed"], r["reviewed"]) for r in rows), {
            ("partly", "agrees"): 54, ("differs", "agrees"): 9,
            ("inconclusive", "agrees"): 6, ("partly", "differs"): 4,
            ("inconclusive", "differs"): 2, ("inconclusive", "partly"): 2,
            ("differs", "differs"): 1, ("agrees", "partly"): 1,
            ("not_attempted", "differs"): 1, ("differs", "partly"): 1,
            ("partly", "partly"): 1,
        })
        for paper in self.papers.values():
            ids = [row["item"]["id"] for row in paper["reviews"]]
            self.assertEqual(len(set(ids)), len(ids))
            self.assertLessEqual(set(ids), set(paper["ids"]))

    def test_each_historical_override(self):
        for pmc, paper in self.papers.items():
            for row in paper["reviews"]:
                item = copy.deepcopy(row["item"])
                with self.subTest(paper=pmc, item=item["id"], group=row["group"]):
                    self.replay(row, item, set(paper["ids"]))

    def replay(self, row, item, ids):
        errors = []
        computed, measure = checker.verdict_of(item, errors)
        self.assertEqual(errors, [])
        self.assertEqual(computed, row.get("replay", row["computed"]))
        # Identity placeholders are not historical values; validation only checks presence.
        old = {"computed": row["computed"], "verdict": row["reviewed"],
               "by": "fixture-reviewer", "url": "https://example.invalid/review"}
        item["review"] = dict(old)
        if "reason" in row:
            item["review"]["reason"] = copy.deepcopy(row["reason"])
        before = copy.deepcopy(item["review"])
        for unchanged in (False, True):
            errors, warnings = [], []
            base = {item["id"]: old} if unchanged else {}
            verdict, _ = checker.apply_review(item, computed, measure, errors, warnings, base, ids)
            missing = "reason" not in row
            stale = computed != old["computed"]
            self.assertEqual(verdict, computed if stale else old["verdict"])
            self.assertEqual(len(errors), int(missing and not unchanged) + int(stale), errors)
            self.assertEqual(len(warnings), int(missing and unchanged), warnings)
            if missing:
                self.assertIn("a review needs reason", (warnings if unchanged else errors)[0])
            if stale:
                self.assertIn("review it again", errors[-1])
            self.assertEqual(item["review"], before)

        if row["group"] in MISSING:
            # Canonical rejected templates for the three historical missing-reason
            # categories, not copies of the historical free text.
            errors, warnings = [], []
            item["review"]["reason"] = {"kind": "judgment", "text": MISSING[row["group"]]}
            checker.apply_review(item, computed, measure, errors, warnings, {}, ids)
            self.assertIn("gives no reason", errors[0])
            self.assertEqual(warnings, [])

        if "noise" in row:
            # Independently translatable evidence, never an override in the numeric test.
            del item["review"]
            for index, noise in row["noise"]:
                item["values"]["fields"][index]["noise"] = noise
            errors = []
            got, _ = checker.verdict_of(item, errors)
            self.assertEqual(errors, [])
            self.assertEqual(got, row.get("with_noise", row["reviewed"]))
            if got == "agrees":
                self.assertTrue(item["_basis"].startswith("within noise"))


MISSING = {
    "without_comment": "Review card: Agrees, without comment.",
    "empty_reference": "Set per review comment.",
    "bare_decision": "Partly → Agrees.",
}

if __name__ == "__main__":
    unittest.main()
