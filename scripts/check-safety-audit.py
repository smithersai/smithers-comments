"""Require a reviewed entry for every runtime file, including new modules."""
import hashlib
from pathlib import Path
import re

files = {str(p): hashlib.sha256(p.read_bytes()).hexdigest()
         for folder in ("src", "bin") for p in Path(folder).rglob("*") if p.is_file()}
seen = set()
for row in Path("SAFETY.md").read_text().splitlines():
    if not row.startswith("["):
        continue
    match = re.fullmatch(r"\[(FV|TEST|FUZZ|ARG)\] (\S+) ([0-9a-f]{64}) (\S+) (.{20,})", row)
    if not match:
        raise SystemExit("Malformed audit entry: " + row)
    tier, name, digest, evidence, reason = match.groups()
    if name in seen or files.get(name) != digest or not Path(evidence).is_file():
        raise SystemExit("Audit drift: " + name)
    seen.add(name)
if not seen or seen != files.keys():
    raise SystemExit(f"Missing review: {files.keys() - seen}")
print(len(seen), "runtime entries, zero drift")
