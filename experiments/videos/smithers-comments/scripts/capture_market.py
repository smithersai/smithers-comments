#!/usr/bin/env python3
"""Read public package registries (anonymous GET requests only) and write data/market.json.

    python3 scripts/capture_market.py --as-of 2026-12-25

Release counts cover the 90 days that end on --as-of. They show release
activity. They say nothing about how many people use a package.
"""
import argparse
import datetime as dt
import json
import pathlib
import urllib.error
import urllib.request

HERE = pathlib.Path(__file__).resolve().parent.parent
NPM = ["eslint-plugin-jsdoc", "eslint-plugin-tsdoc", "typedoc"]
PYPI = ["pydoclint", "darglint"]


def get(url):
    try:
        with urllib.request.urlopen(url, timeout=60) as reply:
            return reply.status, json.load(reply)
    except urllib.error.HTTPError as error:
        return error.code, None


def npm(name):
    url = "https://registry.npmjs.org/" + name.replace("/", "%2f")
    status, body = get(url)
    if body is None:
        return {"url": url, "status": status}
    releases = sorted((when[:10], version) for version, when in body["time"].items() if version in body["versions"])
    return {"url": url, "status": status, "about": body.get("description"), "tags": body["dist-tags"],
            "releases": releases}


def pypi(name):
    url = f"https://pypi.org/pypi/{name}/json"
    status, body = get(url)
    releases = sorted((files[0]["upload_time_iso_8601"][:10], version)
                      for version, files in body["releases"].items() if files)
    return {"url": url, "status": status, "about": body["info"]["summary"], "releases": releases}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--as-of", required=True, type=dt.date.fromisoformat)
    as_of = parser.parse_args().as_of
    since = (as_of - dt.timedelta(days=90)).isoformat()
    tools = {}
    for name, read in [(n, npm) for n in NPM] + [(n, pypi) for n in PYPI]:
        found = read(name)
        dated = [r for r in found.pop("releases") if r[0] <= as_of.isoformat()]
        tools[name] = {**found, "in_window": sum(r[0] >= since for r in dated), "last": dated[-1]}
    engine = npm("@smthrs/flows")
    engine["releases"] = [r for r in engine["releases"] if r[0] <= as_of.isoformat()]
    out = {"as_of": as_of.isoformat(), "since": since, "smithers-comments": npm("smithers-comments"),
           "engine": engine, "tools": tools}
    (HERE / "data/market.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf8")
    print(json.dumps(out, indent=1))


if __name__ == "__main__":
    main()
