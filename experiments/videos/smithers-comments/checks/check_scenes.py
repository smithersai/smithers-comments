#!/usr/bin/env python3
"""Audit layout, captions, evidence and code excerpts without rendering a video.

    python3 checks/check_scenes.py [--checkout PATH_TO_SMITHERS_COMMENTS]
"""
import argparse
import json
import pathlib
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from kit import FPS, STAGE_BOTTOM, WIDTH, data  # noqa: E402
from render import VIDEOS, film  # noqa: E402
from scenes.engineering import CASES, EXCERPTS  # noqa: E402

PROBLEMS = []


def expect(condition, message):
    if not condition:
        PROBLEMS.append(message)


def layout(slug, every):
    movie, seen = film(slug), set()
    for index in range(0, movie.frames, every):
        canvas = movie.frame(index)
        boxes = canvas.boxes
        for i, (x0, y0, x1, y1, text) in enumerate(boxes):
            where = f"{slug} {index / FPS:.1f}s"
            caption = y0 >= STAGE_BOTTOM
            if x0 < 40 or x1 > WIDTH - 40 or y0 < 20 or y1 > 712 or (not caption and y1 > STAGE_BOTTOM - 6):
                seen.add((text, f"{where}: outside safe area: {text!r} {x0, y0, x1, y1}"))
            for left, top, right, bottom in canvas.cards:
                if left <= x0 < right and top < y0 and y1 < bottom and x1 > right - 8:
                    seen.add((text, f"{where}: runs out of its panel: {text!r}"))
            for a0, b0, a1, b1, other in boxes[i + 1:]:
                if min(x1, a1) - max(x0, a0) > 1 and min(y1, b1) - max(y0, b0) > 1:
                    seen.add((text + other, f"{where}: overlap: {text!r} and {other!r}"))
    first = {}
    for key, message in sorted(seen):
        first.setdefault(key, message)
    PROBLEMS.extend(first.values())


def captions(slug):
    movie = film(slug)
    expect(45 <= movie.seconds <= 90, f"{slug}: {movie.seconds:.1f} s is outside 45 to 90 s")
    covered = sum(c.end - c.start for c in movie.cues) / movie.seconds
    expect(covered >= .9, f"{slug}: captions cover {covered:.0%}")
    for cue in movie.cues:
        rate = len(cue.text) / (cue.end - cue.start)
        expect(rate <= 17, f"{slug}: {rate:.1f} characters a second: {cue.text}")
    expect((HERE / "captions" / f"{slug}.vtt").read_text(encoding="utf8") == movie.vtt(), f"{slug}: sidecar captions are old")
    print(f"{slug}: {movie.seconds:.2f} s, {len(movie.cues)} captions, {covered:.1%} covered")


def claims():
    """Numbers spoken in captions must match the recorded evidence."""
    e, m, r = data("evidence.json"), data("market.json"), data("repository.json")
    t, inline, external = e["tutorial"], e["cache"]["inline"], e["cache"]["external"]
    said = " ".join(c.text for slug in VIDEOS for c in film(slug).cues)
    facts = {
        "npm 404": m["smithers-comments"]["status"] == 404,
        "19 versions": len(m["engine"]["releases"]) == 19 and "19 versions" in said,
        "next engine release": m["engine"]["releases"][-1] == ["2026-12-25", "1.0.0-rc.29"],
        "73 versions": m["tools"]["eslint-plugin-jsdoc"]["in_window"] == 73 and "73 versions" in said,
        "63 tests": r["vitest"]["passed"] == r["vitest"]["tests"] == 63 and "All 63 tests" in said,
        "179 comments": "comments: 179  diagnostics: 0" in e["self_check"]["stdout"] and "179 comments" in said,
        "tutorial exits": [t[s]["exit"] for s in ("check_before", "fix", "check_after", "check_external")] == [1, 0, 0, 0],
        "dry run wrote nothing": t["dry_run_left_source_unchanged"],
        "render restores the file": t["round_trip_identical"],
        "trace key was used by the CLI": t["cache_file_has_trace_key"],
        "ten key fields": len(EXCERPTS["key"][1]) == 10,
        "one edit, one check": inline["edit_one_body"]["cacheMisses"] == external["edit_one_body"]["cacheMisses"] == 1,
        "inserted line": (inline["insert_line_at_top"]["cacheMisses"], external["insert_line_at_top"]["cacheMisses"]) == (24, 0),
        "chart cases exist": all(name in inline and name in external for name, _ in CASES),
    }
    for name, ok in facts.items():
        expect(ok, f"evidence does not support: {name}")
    print(f"evidence: {sum(facts.values())} of {len(facts)} claims supported")


def excerpts(checkout):
    for name, (file, lines) in EXCERPTS.items():
        source = (checkout / file).read_text(encoding="utf8")
        expect("\n".join(lines) in source, f"excerpt {name} is not in {file}")
    version = json.loads((checkout / "package.json").read_text(encoding="utf8"))
    expect(version["version"] == data("repository.json")["version"], "package version differs")
    expect(version["dependencies"]["@smthrs/flows"] == data("repository.json")["engine_pin"], "engine pin differs")
    print(f"excerpts: {len(EXCERPTS)} compared with the checkout")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--checkout", type=pathlib.Path)
    parser.add_argument("--every", type=int, default=15, help="audit every Nth frame")
    options = parser.parse_args()
    for slug in VIDEOS:
        layout(slug, options.every)
        captions(slug)
    claims()
    if options.checkout:
        excerpts(options.checkout)
    else:
        print("excerpts: skipped, no --checkout given")
    print("\n".join(PROBLEMS) if PROBLEMS else "ok")
    sys.exit(bool(PROBLEMS))


if __name__ == "__main__":
    main()
