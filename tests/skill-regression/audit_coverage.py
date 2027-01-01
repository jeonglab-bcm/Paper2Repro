"""Check the #127 coverage inventory without treating acknowledged gaps as coverage."""
import argparse
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
MATRIX = HERE / "audit-coverage.md"
FINDINGS = {f"A{i}" for i in range(1, 9)} | {f"B{i}" for i in range(1, 7)}
# Explicit snapshot of findings without a demonstrated complete local check.
BASELINE_GAPS = {"A1", "A3", "A4", "A6", "A7", "B1", "B2", "B3", "B4", "B5", "B6"}


def inspect(text, *, strict):
    seen, errors = set(), []
    for line in text.splitlines():
        if not line.startswith("| "):
            continue
        parts = [part.strip() for part in line.strip("|").split("|")]
        if parts[0] in {"Finding", "---"}:
            continue
        if len(parts) != 5:
            errors.append(f"{parts[0]}: malformed matrix row")
            continue
        fid, status, check, proof, notes = parts
        if fid not in FINDINGS or fid in seen:
            errors.append(f"{fid}: unknown or duplicate matrix row")
        seen.add(fid)
        if not all((check, proof, notes)):
            errors.append(f"{fid}: matrix row missing evidence or explanation")
        if status == "gap":
            if strict:
                errors.append(f"{fid}: coverage incomplete")
            elif fid not in BASELINE_GAPS:
                errors.append(f"{fid}: new coverage gap")
        elif status == "covered":
            # Covered rows must point to real local enforcement and a named negative
            # case in an existing suite; the workflow runs that suite independently.
            check_file, _, symbol = check.strip("`").partition("::")
            test_file, _, case = proof.strip("`").partition("::")
            for what, name, needle in (("check", check_file, symbol), ("negative test", test_file, case)):
                path = (ROOT / name).resolve()
                if (not needle or not path.is_relative_to(ROOT) or not path.is_file()
                        or needle not in path.read_text()):
                    errors.append(f"{fid}: {what} not found: {name}::{needle}")
        else:
            errors.append(f"{fid}: invalid coverage status {status!r}")
    errors.extend(f"{fid}: missing matrix row" for fid in sorted(FINDINGS - seen))
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--strict", action="store_true", help="fail for every incomplete finding")
    args = parser.parse_args()
    text = MATRIX.read_text()
    gaps = [line.split("|")[1].strip() for line in text.splitlines() if "| gap |" in line]
    if gaps:
        print(f"Incomplete audit coverage ({len(gaps)}/{len(FINDINGS)}): {', '.join(gaps)}")
    errors = inspect(text, strict=args.strict)
    for error in errors:
        print(f"FAIL: {error}")
    if not errors:
        print("Audit gap baseline: no regressions" if gaps else "Audit inventory: no gaps")
    return int(bool(errors))


if __name__ == "__main__":
    raise SystemExit(main())
