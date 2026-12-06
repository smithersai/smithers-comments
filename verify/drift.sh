set -eu
pins=verify/smt/model_pins.json
backup=$(mktemp)
cp "$pins" "$backup"
trap 'cp "$backup" "$pins"; rm -f "$backup"' EXIT
sed -i 's/"Lexer.ts": "/&0/' "$pins"
if python3 verify/smt/run_smt_suite.py --check; then
  echo "Mutated pin accepted" >&2
  exit 1
fi
echo "Mutated pin rejected"
