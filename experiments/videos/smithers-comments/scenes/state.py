"""State: what is public about smithers-comments on the capture date."""
import datetime as dt
import re

from kit import (BLUE, CARD, Cue, Film, INK, MARGIN, MUTED, NOTE, NOTE_TINT, RULE, STALE, STALE_TINT, Scene,
                 data, width)

REPO, MARKET, EVIDENCE = data("repository.json"), data("market.json"), data("evidence.json")
SELF = [int(n) for n in re.search(r"files: (\d+)  comments: (\d+)  diagnostics: (\d+)",
                                  EVIDENCE["self_check"]["stdout"]).groups()]
TESTS = REPO["vitest"]


def day(text, year=True):
    d = dt.date.fromisoformat(text)
    return f"{d.day} {d:%b}" + (f" {d.year}" if year else "")


def drift(c, k):
    c.title("Comments drift away from code")
    c.card(MARGIN, 170, 1168, 220)
    lines = ["// Returns true when the session store cannot be reached.",
             "export function allowWhenOffline(): boolean {", "  return false", "}"]
    hot = k.on(0, 1.6)
    step = width("0", "mono", 28)
    c.rect(MARGIN + 30 + 11 * step - 4, 199, 4 * step + 8, 38, STALE_TINT, hot, 5)
    c.rect(MARGIN + 30 + 9 * step - 4, 295, 5 * step + 8, 38, STALE_TINT, hot, 5)
    for i, line in enumerate(lines):
        c.code_line(MARGIN + 30, 228 + i * 48, line, 28)
    c.text(MARGIN, 450, "The comment says true. The code says false.", "bold", 28, STALE, hot)
    c.text(MARGIN, 510, "smithers-comments", "monob", 28, INK, k.on(1))
    c.text(MARGIN + width("smithers-comments ", "monob", 28), 510, "is a command-line tool that finds this.", "body", 28, INK,
           k.on(1))
    c.source(f"Public state as read on {day(MARKET['as_of'])}", k.on(1, .4))


def release(c, k):
    c.title("The source is ahead of any release")
    y = 190
    c.text(MARGIN, y, "In the repository", "bold", 24, MUTED)
    c.text(MARGIN, y + 62, f'"version": "{REPO["version"]}"', "monob", 34, INK)
    c.text(MARGIN, y + 108, f"package.json, main at {REPO['commit'][:7]}, {day(REPO['commit_date'])}", "body", 22, MUTED)
    c.rect(MARGIN, 346, 1168, 1, RULE)
    a = k.on(1)
    c.text(MARGIN, 396, "On the npm registry", "bold", 24, MUTED, a)
    c.text(MARGIN, 458, "GET /smithers-comments", "monob", 34, INK, a)
    x = MARGIN + width("GET /smithers-comments   ", "monob", 34)
    c.text(x, 458, f"{MARKET['smithers-comments']['status']} Not found", "monob", 34, STALE, k.on(1, .8))
    c.text(MARGIN, 504, f"registry.npmjs.org, {day(MARKET['as_of'])}", "body", 22, MUTED, a)
    c.text(MARGIN, 572, "Today it runs from a source checkout.", "bold", 26, INK, k.on(2))


def adoption(c, k):
    c.title("Adoption cannot be measured yet")
    rows = [("npm downloads", "None to count", "The package is not published", STALE, 0),
            ("Stars, forks, issues", "Not available", "The GitHub API refused this environment", MUTED, 1),
            ("Outside users", "No figure found", "The README and docs name none", MUTED, 1),
            ("Pull request refs", str(REPO["pull_request_refs"]), "Open or closed state not available", INK, 2)]
    for i, (label, value, why, color, cue) in enumerate(rows):
        y, a = 200 + i * 98, k.on(cue, .15 * (i % 3))
        c.text(MARGIN, y, label, "body", 28, INK, a)
        c.text(420, y, value, "bold", 28, color, a)
        c.text(700, y, why, "body", 24, MUTED, a)
        c.rect(MARGIN, y + 34, 1168, 1, RULE, a)
    c.source(f"registry.npmjs.org and github.com, read {day(REPO['read_on'])}")


def page(c, x, y, w, rows, title, a=1.0):
    """A file drawn as bars. True rows are comments."""
    c.card(x, y, w, 34 + 22 * len(rows), a)
    for i, (note, size) in enumerate(rows):
        c.rect(x + 22, y + 24 + i * 22, size * (w - 44), 9, NOTE if note else (176, 182, 192), a, 4)
    c.text(x, y - 14, title, "monob", 20, INK, a)


def workflows(c, k):
    c.title("Two places to keep a comment")
    source = [(1, .8), (0, .62), (0, .5), (0, .1), (1, .7), (0, .7), (0, .4), (0, .1)]
    c.text(MARGIN, 160, "Inline mode", "bold", 28)
    page(c, MARGIN, 220, 400, source, "src/session.ts")
    c.text(MARGIN, 478, "Comments stay in the source file.", "body", 24, MUTED)
    c.text(MARGIN, 522, "check, fix", "mono", 22, NOTE)
    a = k.on(1)
    c.text(600, 160, "External mode", "bold", 28, INK, a)
    page(c, 600, 220, 290, [r for r in source if not r[0]], "src/session.ts", a)
    page(c, 934, 220, 290, [(1, .9), (1, .55), (1, .75)], ".comments/…", k.on(1, .5))
    c.text(600, 478, "Prose moves to Markdown files in .comments/", "body", 24, MUTED, a)
    c.text(600, 522, "extract, check, fix, render", "mono", 22, NOTE, a)
    c.source("docs/concepts/modes.md and docs/reference/cli.md at " + REPO["commit"][:7])


def field(c, x, y, count, columns, gap, r, color, progress):
    for i in range(round(count * progress)):
        c.dot(x + (i % columns) * gap, y + (i // columns) * gap, r, color)


def measured(c, k):
    files, comments, found = SELF
    c.title("What can be measured: the code itself")
    c.text(MARGIN, 172, f"{TESTS['passed']} of {TESTS['tests']} tests pass", "bold", 28)
    c.text(MARGIN, 206, f"{TESTS['files']} test files, one dot per test", "body", 22, MUTED)
    field(c, MARGIN + 9, 250, TESTS["tests"], 14, 30, 9, BLUE, k.on(0, .3, 1.4))
    a = k.on(1)
    c.text(600, 172, f"{comments} of its own comments, {found} problems", "bold", 28, INK, a)
    c.text(600, 206, f"{files} files, one dot per comment", "body", 22, MUTED, a)
    field(c, 609, 250, comments, 21, 30, 9, NOTE, k.on(1, .3, 1.8))
    c.source(f"Run for this video on Node {EVIDENCE['node'][1:]}. The comment check used the offline rules, not a model.")


def engine(c, k):
    versions = MARKET["engine"]["releases"]
    c.title("The engine underneath moves quickly")
    c.text(MARGIN, 146, f"{len(versions)} versions of @smthrs/flows on npm since {day(versions[0][0])}", "body", 26, MUTED)
    first, last = dt.date(2026, 10, 5), dt.date(2026, 12, 28)
    place = lambda d: MARGIN + 16 + (d - first).days / (last - first).days * 1112
    base = 440
    c.rect(MARGIN, base, 1168, 2, INK)
    for month, label in ((dt.date(2026, 10, 5), "5 Oct"), (dt.date(2026, 11, 2), "2 Nov"), (dt.date(2026, 11, 30), "30 Nov"),
                         (dt.date(2026, 12, 28), "28 Dec")):
        c.rect(place(month), base, 2, 10, INK)
        c.text(place(month), base + 36, label, "body", 20, MUTED, align="center")
    stack, sweep = {}, k.on(0, .3, 2.0)
    for i, (when, version) in enumerate(versions):
        n = stack[when] = stack.get(when, 0) + 1
        x, y = place(dt.date.fromisoformat(when)), base - 18 - (n - 1) * 26
        pinned = version == REPO["engine_pin"]
        on = 1 if i < sweep * len(versions) else 0
        c.dot(x, y, 10, NOTE if pinned and k.on(1) > .5 else BLUE, on)
        if pinned:
            c.arrow([(x, y - 74), (x, y - 20)], NOTE, k.on(1), 2)
            c.text(x + 10, y - 86, "rc.28, used by smithers-comments", "bold", 22, NOTE, k.on(1), "right")
    c.text(1224, 540, "rc.29 arrived on 25 Dec, after this commit", "body", 22, INK, k.on(1, .8), "right")
    c.source(f"registry.npmjs.org/@smthrs/flows, read {day(MARKET['as_of'])}. One dot per version.")


def field_of_tools(c, k):
    c.title("Established neighbours")
    c.text(MARGIN, 140, f"Versions released in the 90 days to {day(MARKET['as_of'])}", "body", 24, MUTED)
    order = sorted(MARKET["tools"].items(), key=lambda item: (-item[1]["in_window"], item[0]))
    top = order[0][1]["in_window"]
    for i, (name, tool) in enumerate(order):
        y, n = 192 + i * 83, tool["in_window"]
        grow = k.on(0, .3 + i * .12, .9)
        c.text(MARGIN, y, name, "monob", 22)
        c.rect(400, y - 20, max(3, 640 * n / top * grow), 26, BLUE, radius=4)
        note = f"{n}" if n else f"0, last on {day(tool['last'][0])}"
        c.text(400 + max(3, 640 * n / top) + 14, y, note, "bold", 22, INK, k.on(0, .8 + i * .12))
        c.text(MARGIN, y + 32, tool["about"].rstrip("."), "body", 20, MUTED, k.on(1, i * .1))
    c.source("npm and PyPI registries. Release counts show activity, not users.")


def next_signal(c, k):
    c.title("What to watch next")
    steps = [("First npm release", "Installs become possible with npx", 0),
             ("Download counts", "Adoption can be tracked by week", 0),
             ("Named outside users", "Evidence from other projects", 1)]
    for i, (head, sub, cue) in enumerate(steps):
        x, a = MARGIN + i * 404, k.on(cue, .3 * i if cue == 0 else 0)
        c.card(x, 220, 360, 170, a, CARD if i else NOTE_TINT, NOTE if i == 0 else RULE)
        c.text(x + 24, 292, head, "bold", 27, INK, a)
        c.text(x + 24, 336, sub, "body", 20, MUTED, a)
        if i:
            c.arrow([(x - 40, 305), (x - 12, 305)], INK, a, 3)
    c.text(MARGIN, 480, "None of these appear in the sources read on 25 Dec 2026.", "body", 26, INK, k.on(1, .4))


FILM = Film("state", "smithers-comments: public state, 25 December 2026", [
    Scene("drift", drift, ["Code changes. The comment beside it often stays the same.",
                           "smithers-comments looks for that gap. This is its public state on 25 December 2026."]),
    Scene("release", release, ["The source calls itself version 1.0.0-rc.18.",
                               "The npm registry has no package by that name.",
                               "So anyone trying it today runs a source checkout."]),
    Scene("adoption", adoption, ["With no package there are no downloads to count.",
                                 "Stars, issues and outside users could not be read, so they are left blank.",
                                 "The public remote does list three pull request refs."]),
    Scene("workflows", workflows, ["The tool supports two workflows. Inline mode checks comments where they are.",
                                   "External mode moves prose into a comments folder and can weave it back."]),
    Scene("measured", measured, ["We ran the test suite at this commit. All 63 tests passed.",
                                 "The tool also checked its own 179 comments and reported no problems."]),
    Scene("engine", engine, ["It is built on the Smithers flow engine, which published 19 versions in 11 weeks.",
                             "This commit uses release candidate 28. The next one arrived on 25 December."]),
    Scene("tools", field_of_tools, ["Older tools already cover doc comments. One shipped 73 versions in 90 days.",
                                    Cue("They focus on doc comments. This one also checks ordinary prose comments.", .6)]),
    Scene("next", next_signal, ["A first npm release would make installs and downloads visible.",
                                "Until then, treat this as tested software with unknown adoption."]),
])
