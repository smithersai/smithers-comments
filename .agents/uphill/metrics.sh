set -eu
measure() {
  if python3 "$2"; then value=pass; else value=fail; fi
  echo "$1 $value" >> "$UPHILL_METRICS"
}
measure audit scripts/check-safety-audit.py
measure models verify/smt/run_smt_suite.py
