#!/usr/bin/env python3
"""Run the real CLI and record what it printed.

    python3 scripts/capture_evidence.py --checkout <installed checkout> --work <new empty directory>

Everything uses --offline, so no model, API key or network is involved.
Writes data/evidence.json, which the product and engineering videos read.
"""
import argparse
import json
import pathlib
import platform
import statistics
import subprocess
import time

HERE = pathlib.Path(__file__).resolve().parent.parent
COMMENTS = 24
TIMED_RUNS = 7


class Repo:
    def __init__(self, checkout, root):
        root.mkdir(parents=True)
        self.root = root
        self.cli = str(checkout / "bin" / "smithers-comments.mjs")

    def write(self, rel, text):
        path = self.root / rel
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(text, encoding="utf8")

    def read(self, rel):
        return (self.root / rel).read_text(encoding="utf8")

    def run(self, *args):
        started = time.perf_counter()
        done = subprocess.run(["node", self.cli, *args], cwd=self.root, capture_output=True, text=True)
        if done.returncode not in (0, 1):
            raise SystemExit(f"{args} exited {done.returncode}: {done.stderr}")
        return {
            "command": "smithers-comments " + " ".join(args),
            "exit": done.returncode,
            "stdout": done.stdout.rstrip("\n"),
            "stderr": done.stderr.rstrip("\n"),
            "ms": round((time.perf_counter() - started) * 1000),
        }


def tutorial(checkout, work):
    repo = Repo(checkout, work / "tutorial")
    source = (HERE / "example/src/session.ts").read_text(encoding="utf8")
    repo.write("src/session.ts", source)
    steps = {"source": source}
    steps["check_before"] = repo.run("check", "--offline")
    trace = subprocess.run(
        ["node", str(HERE / "scripts/trace.mjs"), str(checkout), str(repo.root), "src/session.ts", "c_10_1"],
        capture_output=True, text=True, check=True)
    steps["trace"] = json.loads(trace.stdout)
    steps["cache_file_has_trace_key"] = (
        steps["trace"]["cacheKey"] in json.loads(repo.read(".smithers/comments-cache.json"))["entries"])
    steps["dry_run"] = repo.run("fix", "--offline", "--dry-run")
    steps["dry_run_left_source_unchanged"] = repo.read("src/session.ts") == source
    steps["fix"] = repo.run("fix", "--offline")
    steps["fixed_source"] = repo.read("src/session.ts")
    steps["check_after"] = repo.run("check", "--offline")
    steps["init"] = repo.run("init", "--mode", "external")
    steps["extract"] = repo.run("extract")
    steps["clean_source"] = repo.read("src/session.ts")
    steps["sidecar"] = repo.read(".comments/src/session.ts.md")
    steps["check_external"] = repo.run("check", "--offline")
    steps["render"] = repo.run("render", "--file", "src/session.ts")
    steps["round_trip_identical"] = steps["render"]["stdout"].rstrip("\n") == steps["fixed_source"].rstrip("\n")
    return steps


def generated_source():
    return "\n".join(
        f"// Keeps lane {i} below the shared budget so that one tenant cannot starve the rest.\n"
        f"export function lane{i}(used: number): number {{\n  return Math.max(0, {100 + i} - used)\n}}\n"
        for i in range(COMMENTS))


def cache_experiment(checkout, work, mode):
    repo = Repo(checkout, work / f"cache-{mode}")
    repo.write("src/lanes.ts", generated_source())
    if mode == "external":
        repo.run("init", "--mode", "external")
        repo.run("extract")
    config = {"mode": mode}
    rows = {}

    def check(name):
        report = json.loads(repo.run("check", "--offline", "--json")["stdout"])
        rows[name] = {k: report[k] for k in ("commentsChecked", "cacheHits", "cacheMisses")}

    check("cold")
    check("unchanged")
    repo.write("src/lanes.ts", repo.read("src/lanes.ts").replace("107 - used", "207 - used"))
    check("edit_one_body")
    repo.write("src/lanes.ts", 'export const REGION = "eu"\n' + repo.read("src/lanes.ts"))
    check("insert_line_at_top")
    repo.write(".smithers/comments.json", json.dumps({**config, "rubric": "Explain why, not what."}))
    check("change_rubric")
    return rows


def timing(checkout, work):
    repo = Repo(checkout, work / "timing")
    repo.write("src/lanes.ts", generated_source())
    repo.run("check", "--offline")
    miss = [repo.run("check", "--offline", "--no-cache")["ms"] for _ in range(TIMED_RUNS)]
    hit = [repo.run("check", "--offline")["ms"] for _ in range(TIMED_RUNS)]
    return {"runs": TIMED_RUNS, "all_miss_ms": miss, "all_hit_ms": hit,
            "all_miss_median": statistics.median(miss), "all_hit_median": statistics.median(hit)}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--checkout", required=True, type=pathlib.Path)
    parser.add_argument("--work", required=True, type=pathlib.Path)
    options = parser.parse_args()
    checkout, work = options.checkout.resolve(), options.work.resolve()
    if work.exists():
        raise SystemExit(f"{work} already exists; pass a new directory")
    evidence = {
        "captured": time.strftime("%Y-%m-%dT%H:%MZ", time.gmtime()),
        "node": subprocess.run(["node", "-v"], capture_output=True, text=True).stdout.strip(),
        "platform": platform.system() + " " + platform.machine(),
        "tutorial": tutorial(checkout, work),
        "cache": {"comments": COMMENTS, **{m: cache_experiment(checkout, work, m) for m in ("inline", "external")}},
        "timing": timing(checkout, work),
        "self_check": Repo(checkout, work / "self").run("check", "--offline", "--no-cache", "--cwd", str(checkout)),
    }
    evidence["self_check"]["command"] = "smithers-comments check --offline --no-cache"
    (HERE / "data/evidence.json").write_text(json.dumps(evidence, indent=2) + "\n", encoding="utf8")
    print(json.dumps({"cache": evidence["cache"], "timing": evidence["timing"]}, indent=1))


if __name__ == "__main__":
    main()
