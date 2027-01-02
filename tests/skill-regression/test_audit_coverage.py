"""Negative cases for the audit inventory gate, not for the findings themselves."""
import unittest

from audit_coverage import BASELINE_GAPS, MATRIX, inspect


class AuditCoverage(unittest.TestCase):
    def test_incomplete_baseline_passes_ci_but_not_strict(self):
        text = MATRIX.read_text()
        self.assertEqual(inspect(text, strict=False), [])
        self.assertEqual(set(inspect(text, strict=True)),
                         {f"{finding}: coverage incomplete" for finding in BASELINE_GAPS})

    def test_dropping_a_covered_finding_fails(self):
        text = "\n".join(line for line in MATRIX.read_text().splitlines()
                         if not line.startswith("| A2 |"))
        self.assertIn("A2: missing matrix row", inspect(text, strict=False))

    def test_downgrading_a_covered_finding_fails(self):
        text = MATRIX.read_text().replace("| A2 | covered |", "| A2 | gap |")
        self.assertIn("A2: new coverage gap", inspect(text, strict=False))

    def test_replacing_a_negative_test_with_a_nonexistent_one_fails(self):
        text = MATRIX.read_text().replace("panel off the published frame", "nonexistent case")
        self.assertTrue(any(e.startswith("A2: negative test not found") for e in inspect(text, strict=False)))


if __name__ == "__main__":
    unittest.main()
