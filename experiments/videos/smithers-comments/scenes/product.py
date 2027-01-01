"""Product: repair one stale comment, using output captured from the real CLI."""
from kit import (CARD, Cue, Film, INK, MARGIN, MUTED, NOTE, NOTE_TINT, PAPER, RULE, STALE, STALE_TINT, Scene, data, lerp,
                 width)

E = data("evidence.json")["tutorial"]
SOURCE, FIXED = E["source"].splitlines(), E["fixed_source"].splitlines()
OK, BAD, WARM = (150, 205, 178), (246, 150, 132), (240, 205, 130)
SMALL = 19
STEP = width("0", "mono", SMALL)


def output(step):
    return E[step]["stdout"].splitlines()


def listing(c, lines, x=MARGIN, y=128, w=900, count=18, marks=(), alpha=1.0):
    leading = 26
    c.card(x, y, w, count * leading + 20, alpha)
    for row, start, length, color, a in marks:
        c.rect(x + 58 + start * STEP - 3, y + 14 + (row - 1) * leading, length * STEP + 6, leading - 1, color, a * alpha, 4)
    for i, line in enumerate(lines[:count]):
        c.text(x + 42, y + 33 + i * leading, str(i + 1), "mono", 18, (150, 150, 150), alpha, "right")
        c.code_line(x + 58, y + 33 + i * leading, line, SMALL, alpha)


def spot(row, word, lines=SOURCE):
    return row, lines[row - 1].index(word), len(word)


def problem(c, k):
    c.title("Three comments, two of them wrong")
    a, b = k.on(1), k.on(2)
    listing(c, SOURCE, marks=[(*spot(4, "now"), STALE_TINT, a), (*spot(6, "nowMs"), STALE_TINT, a),
                              (*spot(10, "true"), STALE_TINT, b), (*spot(12, "false"), STALE_TINT, b)])
    c.text(990, 238, "The parameter", "bold", 23, STALE, a)
    c.text(990, 268, "is called nowMs", "bold", 23, STALE, a)
    c.text(990, 396, "The function", "bold", 23, STALE, b)
    c.text(990, 426, "returns false", "bold", 23, STALE, b)


def setup(c, k):
    c.title("Set up from source")
    c.text(MARGIN, 150, "The package is not on npm yet, so clone it once.", "body", 26, MUTED)
    lines = [("git clone https://github.com/smithersai/smithers-comments.git", 0),
             ("cd smithers-comments && pnpm install --frozen-lockfile", 0),
             ("node bin/smithers-comments.mjs --help", 1)]
    c.card(MARGIN, 190, 1168, 214, fill=INK, outline=INK)
    for i, (line, cue) in enumerate(lines):
        a = k.on(cue, .5 * i if cue == 0 else 0)
        c.text(MARGIN + 28, 246 + i * 58, "$ ", "monob", 23, OK, a)
        c.text(MARGIN + 28 + width("$ ", "monob", 23), 246 + i * 58, line, "monob", 23, PAPER, a)
    c.text(MARGIN, 470, "You need", "bold", 24, INK, k.on(1))
    c.text(MARGIN + 130, 470, "Node.js 22.19 or later, and pnpm", "body", 24, INK, k.on(1))
    c.text(MARGIN, 516, "Shown next as", "bold", 24, INK, k.on(1, .4))
    c.text(MARGIN + 190, 516, "smithers-comments, a shell function for that last command", "body", 24, INK, k.on(1, .4))
    c.source("Condensed from the README quickstart. This video used the source archive for commit a12ac3b.")


def check(c, k):
    c.title("Check the file")
    lines = output("check_before")
    c.terminal(MARGIN, 136, 1168, E["check_before"]["command"], lines, k.on(0, .2, 1.0), k.on(0, 1.4, 1.0),
               size=17, leading=34, colors={"error": BAD})
    y = 446
    a, b = k.on(1), k.on(2)
    c.text(MARGIN, y, "Each problem has", "bold", 26, INK, a)
    c.text(MARGIN, y + 42, "a file and line, a severity, a rule name and a reason", "body", 25, INK, a)
    c.rect(MARGIN, y + 72, 178, 48, STALE_TINT, b, 8)
    c.text(MARGIN + 89, y + 105, f"exit code {E['check_before']['exit']}", "bold", 24, STALE, b, "center")
    c.text(MARGIN + 200, y + 105, "so a build can stop here", "body", 25, INK, b)


def repair(c, k):
    c.title("Preview, then repair")
    done = k.on(1, 1.4)
    c.terminal(MARGIN, 128, 570, "fix --offline --dry-run", output("dry_run")[1:], k.on(0, .2, .8),
               k.on(0, 1.1))
    c.text(MARGIN, 268, "Nothing is written yet.", "body", 24, MUTED, k.on(0, 1.4))
    if k.on(1) > .01:
        c.terminal(654, 128, 570, "fix --offline", output("fix")[1:], k.on(1, .1, .8), k.on(1, 1.0))
        c.text(654, 268, "The file is updated.", "body", 24, MUTED, done)
    changed = [i for i, (a, b) in enumerate(zip(SOURCE, FIXED)) if a != b]
    assert len(SOURCE) == len(FIXED) and len(changed) == 2
    for n, i in enumerate(changed):
        y = 320 + n * 122
        for old, line, tint, ink, a in ((1, SOURCE[i], STALE_TINT, STALE, done), (0, FIXED[i], NOTE_TINT, NOTE, done)):
            top = y + (0 if old else 46)
            c.rect(MARGIN, top, 1168, 44, tint, a, 6)
            c.text(MARGIN + 20, top + 30, "-" if old else "+", "monob", 22, ink, a)
            c.text(MARGIN + 50, top + 30, line.strip(), "mono", 22, ink, a)
            c.text(MARGIN + 1148, top + 29, f"line {i + 1}", "body", 18, MUTED, a, "right")
    c.source("Commands shortened: each starts with smithers-comments.")


def verify(c, k):
    c.title("Check again")
    lines = output("check_after")
    c.terminal(MARGIN, 136, 1168, E["check_after"]["command"], lines, k.on(0, .2, .9), k.on(0, 1.2, .6), size=22, leading=38,
               colors={"diagnostics: 0": OK})
    rows = [("diagnostics: 0", "nothing left to report", 1), (f"exit code {E['check_after']['exit']}", "a build can continue", 1),
            ("1 hits, 2 misses", "only the two rewritten comments needed a verdict", 2)]
    for i, (left, right, cue) in enumerate(rows):
        a = k.on(cue, .25 * i if cue == 1 else 0)
        c.text(MARGIN, 390 + i * 62, left, "monob", 25, NOTE, a)
        c.text(400, 390 + i * 62, right, "body", 26, INK, a)
    c.source("With --offline, “agent calls” means calls to the built-in rules. No model is contacted.", k.on(2))


def judgement(c, k):
    c.title("Then read the diff yourself")
    c.code_line(MARGIN, 200, FIXED[9], 26)
    c.code_line(MARGIN, 248, FIXED[10], 26)
    c.code_line(MARGIN, 296, FIXED[11], 26)
    c.code_line(MARGIN, 344, FIXED[12], 26)
    c.text(MARGIN, 430, "The offline fix changed true to false in the comment.", "body", 28, INK, k.on(0))
    c.text(MARGIN, 486, "It assumes the code is right. If the code was the bug, fix the code instead.", "bold", 28, STALE, k.on(1))


def external(c, k):
    c.title("Or keep prose outside the source")
    clean = E["clean_source"].splitlines()[4:7]
    entry = E["sidecar"].split("## @allowWhenOffline-comment\n")[1].split("\n\n## ")[0].splitlines()
    c.text(MARGIN, 140, "smithers-comments init --mode external", "monob", 20, NOTE)
    c.text(640, 140, "smithers-comments extract", "monob", 20, NOTE, k.on(0, .6))
    c.text(MARGIN, 190, "src/session.ts", "monob", 20)
    c.card(MARGIN, 204, 1168, 134)
    leave, close, arrive = k.on(1, .3), k.on(1, .9, .6), k.on(1, 1.5)
    c.code_line(MARGIN + 22, 236, "// " + entry[-1], 20, 1 - leave)
    for i, line in enumerate(clean):
        c.code_line(MARGIN + 22, 236 + lerp(29, 0, close) + i * 29, line, 20)
    c.arrow([(1040, 346), (1040, 394)], NOTE, k.on(1, .8, .7))
    c.text(MARGIN, 388, ".comments/src/session.ts.md", "monob", 20, INK, k.on(1))
    c.card(MARGIN, 402, 1168, 134, k.on(1))
    c.rect(MARGIN + 14, 500, 1140, 30, NOTE_TINT, arrive, 5)
    rows = ["## @allowWhenOffline-comment", entry[0], entry[4], entry[-1]]
    for i, line in enumerate(rows):
        c.text(MARGIN + 22, 432 + i * 30, line, "mono", 20, INK if i in (1, 2) else NOTE, arrive if i == 3 else k.on(1, .4))
    b = k.on(2)
    c.text(MARGIN, 580, "render --file src/session.ts", "monob", 20, NOTE, b)
    c.text(430, 580, "prints them together again. Here the result matched exactly.", "body", 23, INK, b)
    c.source("Line, placement and style fields omitted from the sidecar.", k.on(1))
    assert E["round_trip_identical"]


def recap(c, k):
    c.title("The whole loop")
    steps = [("check", "find stale comments"), ("fix --dry-run", "preview the edits"), ("fix", "write them"),
             ("check", "expect exit code 0")]
    for i, (name, why) in enumerate(steps):
        x, a = MARGIN + i * 300, k.on(0, .25 * i)
        last = i == 3
        c.box(x, 240, 268, 120, name, why, a, NOTE_TINT if last else CARD, NOTE if last else RULE, NOTE if last else INK, 22)
        if i:
            c.arrow([(x - 30, 300), (x - 10, 300)], INK, a)
    c.text(MARGIN, 450, "Add --offline for the built-in rules.", "body", 26, INK, k.on(1))
    c.text(MARGIN, 494, "Set SMITHERS_COMMENTS_AGENT_CMD to use your own agent. That path was not run here.", "body", 24,
           MUTED, k.on(1, .5))


FILM = Film("product", "smithers-comments: fix a comment that is wrong", [
    Scene("problem", problem, ["This file has three comments. Two no longer match the code.",
                               "One documents a parameter called now. The code calls it nowMs.",
                               "The other promises true while the function returns false."]),
    Scene("setup", setup, ["Install from source, because the npm package does not exist yet.",
                           "You need Node 22.19 or later, and pnpm."]),
    Scene("check", check, [Cue("Run check. The offline flag uses built-in rules, with no model or API key.", .8),
                           "It names the line, the rule and the reason for each problem.",
                           "It also exits with code 1, so a build can fail."]),
    Scene("repair", repair, ["A dry run counts two edits and leaves the file alone.",
                             Cue("Running fix for real rewrites just the two wrong words.", 1.8)]),
    Scene("verify", verify, ["Run check once more.",
                             "It worked if you see zero diagnostics and exit code 0.",
                             "The untouched comment came from the cache."]),
    Scene("judgement", judgement, ["The tool cannot know which side was wrong.",
                                   "It trusted the code, so review the change before you commit."]),
    Scene("external", external, ["External mode is optional. Two commands set it up.",
                                 Cue("Each comment moves to a Markdown file, tied to its function by name.", .8),
                                 "Render puts the comments back for reading."]),
    Scene("recap", recap, ["Check, preview, fix, then check again.",
                           "Start offline. Connect an agent command later if you want deeper review."]),
])
