"""Check reviewed models against pinned production files and require SAT then UNSAT."""
import argparse
import hashlib
import json
from pathlib import Path
import subprocess

here = Path(__file__).resolve().parent
parser = argparse.ArgumentParser()
parser.add_argument("--check", action="store_true", help="verify pins and solve without writing")
parser.parse_args()
models = {"body": "Lexer", "lines": "VirtualFile", "parent": "internal/FsSafe", "cache": "Cache"}
proofs = here / "proofs"
if set(proofs.glob("*.smt2")) != {proofs / (k + ".smt2") for k in models}:
    raise SystemExit("Unexpected proof inventory")
pins = json.loads((here / "model_pins.json").read_text())
for key, module in models.items():
    source = here.parents[1] / ("src/" + module + ".ts")
    proof = proofs / (key + ".smt2")
    for path in (source, proof):
        if pins.pop(path.name) != hashlib.sha256(path.read_bytes()).hexdigest():
            raise SystemExit(f"pin drift: {path}")
    result = subprocess.run(["z3", str(proof)], capture_output=True, text=True, timeout=15)
    if result.returncode or result.stderr or result.stdout.split() != ["sat", "unsat"]:
        raise SystemExit(f"{key}: {result}")
    print(key, "sat / unsat")
if pins:
    raise SystemExit("Unused pins")
print(len(models), "proofs and", len(set(models.values())), "source pins")
