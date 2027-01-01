"""Engineering: follow one real comment through `smithers-comments check --offline`."""
from kit import (BLUE, BLUE_TINT, CARD, Cue, Film, INK, MARGIN, MUTED, NOTE, NOTE_TINT, PAPER, RULE, STALE,
                 STALE_TINT, Scene, data, lerp)

EVIDENCE = data("evidence.json")
TRACE, CACHE, TIMING = EVIDENCE["tutorial"]["trace"], EVIDENCE["cache"], EVIDENCE["timing"]

# Short excerpts of the project's own code (MIT, Smithers). checks/ compares each one with the checkout.
EXCERPTS = {
    "id": ("src/Lexer.ts", ["      id: `c_${startPos.line}_${startPos.col}`,"]),
    "region": ("src/Anchor.ts", [
        "  for (let i = startIdx; i < lines.length && region.length < 5; i++) {",
        "    const text = lines[i]!",
        "    const trimmed = text.trim()",
        "    if (trimmed.length === 0) continue",
        "    if (i > startIdx && /^(?:\\/\\/|#|--)/.test(trimmed)) continue",
        "    if (i > startIdx && NEXT_DECL_RE.test(text)) break",
        "    region.push(text)",
        "  }"]),
    "key": ("src/Cache.ts", [
        "      schemaVersion: 1,",
        "      path: input.path,",
        "      language: input.language,",
        "      mode: input.mode,",
        "      commentId: input.commentId,",
        "      commentStyle: input.commentStyle,",
        "      commentBody: input.commentBody,",
        "      anchoredCodeRegion: input.anchoredCodeRegion,",
        "      rubric: input.rubric,",
        "      modelId: input.modelId"]),
    "flow": ("src/Flows.ts", [
        "    Node.branch({",
        "      if: (found) => found.hit,",
        "      then: (found) => Node.succeed(found),",
        "      else: () =>",
        "        CheckCommentAction.call(pending.request).pipe(",
        "          Node.bindPlanned((response) => StoreVerdictAction.call({ key: pending.cacheKey, response }))",
        "        )",
        "    })"]),
}


def excerpt(c, name, x, y, size, leading, alpha=1.0, w=None, hot=(), glow=0.0):
    file, lines = EXCERPTS[name]
    pad = min(len(line) - len(line.lstrip()) for line in lines)
    c.text(x, y - 14, file, "monob", 19, INK, alpha)
    c.card(x, y, w or 1168, leading * len(lines) + 22, alpha)
    for i, line in enumerate(lines):
        if i in hot:
            c.rect(x + 10, y + 10 + i * leading, (w or 1168) - 20, leading - 2, NOTE_TINT, glow * alpha, 4)
        c.code_line(x + 20, y + 32 + i * leading, line[pad:], size, alpha)


def route(c, k):
    c.title("The path of one check")
    top = [("Cli", "runCli"), ("Flows", "runCheckRepository"), ("Lexer", "lexComments"), ("Validator", "structural rules")]
    low = [("Cache", "computeCacheKey"), ("Flows", "CheckFileFlow"), ("Agent", "AgentValidator"), ("Cli", "report, exit code")]
    w, h, gap = 250, 92, 56
    for i, (name, sub) in enumerate(top):
        a, x = k.on(0, .2 + i * .35), MARGIN + i * (w + gap)
        c.box(x, 170, w, h, name, sub, a, size=24)
        if i:
            c.arrow([(x - gap + 6, 216), (x - 12, 216)], INK, a)
    down = k.on(1)
    right = MARGIN + 3 * (w + gap) + w / 2
    left = MARGIN + w / 2
    c.arrow([(right, 268), (right, 330), (left, 330), (left, 394)], INK, down)
    for i, (name, sub) in enumerate(low):
        a, x = k.on(1, .4 + i * .35), MARGIN + i * (w + gap)
        c.box(x, 406, w, h, name, sub, a, size=24, fill=NOTE_TINT if name == "Cache" else CARD,
              outline=NOTE if name == "Cache" else RULE)
        if i:
            c.arrow([(x - gap + 6, 452), (x - 12, 452)], INK, a)
    hit = k.on(1, 2.0, .9)
    c.arrow([(left, 504), (left, 560), (right, 560), (right, 508)], NOTE, hit)
    c.text(640, 590, "Cached verdict: skip the flow and the validator", "bold", 21, NOTE, k.on(1, 2.4), "center")


def lexer(c, k):
    c.title("The lexer names the comment by position")
    c.card(MARGIN, 128, 1168, 126)
    c.text(MARGIN + 56, 174, "10", "mono", 24, STALE if k.on(1) > .5 else MUTED, align="right")
    c.text(MARGIN + 56, 222, "11", "mono", 24, MUTED, align="right")
    c.code_line(MARGIN + 80, 174, "// " + TRACE["body"], 24)
    c.code_line(MARGIN + 80, 222, TRACE["codeRegion"].splitlines()[0], 24)
    excerpt(c, "id", MARGIN, 322, 25, 40, k.on(0, .5))
    a = k.on(1)
    c.text(MARGIN, 466, TRACE["id"], "monob", 60, INK, a)
    c.text(330, 440, "line 10, column 1", "body", 26, INK, a)
    c.text(330, 474, "This id matters later.", "body", 24, MUTED, k.on(1, .8))
    c.text(MARGIN, 552, f"Anchor line {TRACE['anchorLine']}: the next line that is not blank", "body", 26, INK, k.on(1, 1.6))


def region(c, k):
    c.title("Stage 1 binds it to the code it describes")
    excerpt(c, "region", MARGIN, 150, 19, 28, hot=(0, 5), glow=k.on(0, 1))
    c.text(MARGIN, 440, "Region for this comment", "bold", 24, INK, k.on(0, 2))
    c.card(MARGIN, 456, 584, 122, k.on(0, 2))
    for i, line in enumerate(TRACE["codeRegion"].splitlines()):
        c.code_line(MARGIN + 20, 492 + i * 32, line, 20, k.on(0, 2 + i * .12))
    c.text(664, 440, "Stage 1 rules", "bold", 24, INK, k.on(1))
    for i, line in enumerate(["Empty comments and bare TODOs", "Broken @ref targets", "@param names that do not match"]):
        c.text(664, 486 + i * 38, line, "body", 23, INK, k.on(1, .2 * i))


def key(c, k):
    c.title("Ten fields decide whether work repeats")
    excerpt(c, "key", MARGIN, 150, 20, 31, w=620, hot=(4, 6, 7), glow=k.on(1))
    a = k.on(1, 1.2)
    c.arrow([(690, 316), (752, 316)], INK, a)
    c.text(774, 220, "SHA-256", "bold", 28, INK, a)
    digest = TRACE["cacheKey"]
    for i in range(4):
        c.text(774, 274 + i * 40, digest[i * 16:i * 16 + 16], "mono", 27, NOTE, k.on(1, 1.4 + i * .15))
    c.text(774, 462, "Found in the cache file", "body", 23, MUTED, k.on(1, 2.2))
    c.text(774, 492, "written by this run", "body", 23, MUTED, k.on(1, 2.2))
    assert EVIDENCE["tutorial"]["cache_file_has_trace_key"]
    c.text(MARGIN, 580, "Change any field and the verdict must be computed again.", "body", 25, INK, k.on(0, 1))


def flow(c, k):
    c.title("A miss runs a small flow")
    a = k.on(0, .3)
    y = 176
    c.box(MARGIN, y, 250, 76, "LookupVerdict", None, a, size=21)
    c.arrow([(312, y + 38), (372, y + 38)], INK, a)
    c.box(384, y, 130, 76, "hit?", None, a, BLUE_TINT, BLUE, BLUE, 21)
    miss = k.on(1)
    c.arrow([(520, y + 38), (608, y + 38)], INK, miss)
    c.text(562, y + 24, "miss", "bold", 20, INK, miss, "center")
    c.box(620, y, 250, 76, "CheckComment", None, miss, NOTE_TINT, NOTE, NOTE, 21)
    c.arrow([(876, y + 38), (962, y + 38)], INK, k.on(1, .5))
    c.box(974, y, 250, 76, "StoreVerdict", None, k.on(1, .5), size=21)
    excerpt(c, "flow", MARGIN, 322, 19, 28, k.on(0, .6), hot=(4, 5), glow=k.on(1, .6))
    c.source("On a normal run the hit test happens earlier, in runCheckRepository, so cached comments never start the flow.",
             k.on(1, 1.2))


def verdict(c, k):
    c.title("The verdict comes back with a position")
    c.box(MARGIN, 150, 330, 100, "heuristicLayer", "built-in rules, --offline", k.on(0), NOTE_TINT, NOTE, NOTE, 22)
    c.box(MARGIN, 280, 330, 100, "commandAgentLayer", "your agent command", k.on(0, .4), size=22)
    c.arrow([(394, 200), (476, 200)], NOTE, k.on(1))
    c.card(490, 150, 734, 230, k.on(1))
    rows = [("comment claims", "true", STALE), ("code returns", "false", INK), ("rule", "stale-comment", INK),
            ("severity", "error", STALE)]
    for i, (left, right, color) in enumerate(rows):
        c.text(516, 200 + i * 48, left, "body", 25, MUTED, k.on(1, .15 * i))
        c.text(760, 200 + i * 48, right, "monob", 25, color, k.on(1, .15 * i))
    line = EVIDENCE["tutorial"]["check_before"]["stdout"].splitlines()[1]
    head, message = line.split("]  ")
    a = k.on(1, 1.4)
    c.card(MARGIN, 430, 1168, 104, a, INK, INK)
    c.text(MARGIN + 22, 470, head + "]", "mono", 21, (246, 150, 132), a)
    c.text(MARGIN + 22, 508, message, "mono", 21, PAPER, a)
    c.text(MARGIN, 584, f"The process exits with code {EVIDENCE['tutorial']['check_before']['exit']}.", "body", 25, INK,
           k.on(1, 2))


CASES = [("unchanged", "No change"), ("edit_one_body", "Edit one function"), ("insert_line_at_top", "Insert a line at the top"),
         ("change_rubric", "Change the rubric")]


def misses(c, k):
    total = CACHE["comments"]
    c.title("How much work does one edit cause?")
    c.text(MARGIN, 140, f"Comments judged again, out of {total}, in a generated test file", "body", 24, MUTED)
    c.rect(860, 122, 20, 20, BLUE, radius=4)
    c.text(888, 140, "Inline mode", "body", 22)
    c.rect(1040, 122, 20, 20, NOTE, radius=4)
    c.text(1068, 140, "External mode", "body", 22)
    x0, full = 390, 740
    for i, (name, label) in enumerate(CASES):
        y = 184 + i * 104
        focus = k.on(1) if name == "insert_line_at_top" else 0
        c.rect(MARGIN - 16, y - 8, 1200, 96, STALE_TINT, focus * .8, 8)
        c.text(MARGIN, y + 47, label, "bold" if focus > .5 else "body", 24)
        for j, (mode, color) in enumerate((("inline", BLUE), ("external", NOTE))):
            n = CACHE[mode][name]["cacheMisses"]
            grow = k.on(0, .3 + i * .15, .9)
            c.rect(x0, y + 4 + j * 38, max(3, full * n / total * grow), 30, color, radius=4)
            c.text(x0 + max(3, full * n / total) + 12, y + 27 + j * 38, str(n), "bold", 23, INK, k.on(0, .9 + i * .15))
    c.source("Measured with check --offline --json at commit a12ac3b.")


def why(c, k):
    c.title("One inserted line renames every inline comment")
    shift = k.on(0, .5, .9)
    c.card(MARGIN, 130, 730, 160)
    if shift > .3:
        c.code_line(MARGIN + 72, 172, 'export const REGION = "eu"', 18, (shift - .3) / .7)
    y = lerp(172, 212, shift)
    c.text(MARGIN + 50, y, str(TRACE["line"] + (shift > .5)), "mono", 18, STALE, align="right")
    c.code_line(MARGIN + 72, y, "// " + TRACE["body"], 18)
    c.code_line(MARGIN + 72, y + 34, TRACE["codeRegion"].splitlines()[0], 18)
    c.text(800, 178, "id", "body", 22, MUTED)
    c.text(860, 178, TRACE["id"], "monob", 24, INK)
    c.arrow([(960, 170), (1010, 170)], STALE, shift)
    c.text(1026, 178, TRACE["shiftedId"], "monob", 24, STALE, k.on(0, 1.1))
    c.text(800, 234, "key", "body", 22, MUTED, k.on(0, 2))
    c.text(860, 234, TRACE["cacheKey"][:8], "monob", 24, INK, k.on(0, 2))
    c.arrow([(990, 226), (1040, 226)], STALE, k.on(0, 2.2))
    c.text(1056, 234, TRACE["shiftedCacheKey"][:8], "monob", 24, STALE, k.on(0, 2.4))
    c.text(800, 284, "Same text, same code, new key", "body", 22, INK, k.on(0, 2.8))
    a = k.on(1)
    c.text(MARGIN, 382, "External mode uses the function name", "bold", 26, INK, a)
    c.card(MARGIN, 402, 700, 116, a, NOTE_TINT, NOTE)
    c.text(MARGIN + 24, 446, "## @allowWhenOffline-comment", "monob", 21, NOTE, a)
    c.text(MARGIN + 24, 488, "anchor: symbol allowWhenOffline", "mono", 21, INK, a)
    c.text(800, 452, "The id survives the move,", "body", 24, INK, k.on(1, .5))
    c.text(800, 486, "so the cached verdict does too.", "body", 24, INK, k.on(1, .5))
    c.source("Comments with no symbol to hold on to can still fall back to a line number.", k.on(1, .8))


def cost(c, k):
    c.title("When does that matter?")
    c.text(MARGIN, 144, f"Time for one offline check of {CACHE['comments']} comments, median of {TIMING['runs']} runs", "body", 24,
           MUTED)
    rows = [("All judged again", TIMING["all_miss_median"], BLUE), ("All cached", TIMING["all_hit_median"], NOTE)]
    for i, (label, ms, color) in enumerate(rows):
        y = 196 + i * 78
        c.text(MARGIN, y + 33, label, "body", 25)
        c.rect(300, y, 720 * ms / 1400 * k.on(0, .3 + .2 * i, .9), 48, color, radius=5)
        c.text(300 + 720 * ms / 1400 + 16, y + 34, f"{ms / 1000:.2f} s", "bold", 25, INK, k.on(0, 1))
    c.text(MARGIN, 412, "Offline", "bold", 27, INK, k.on(0, 1.8))
    c.text(260, 412, "Most of the time is fixed. Extra misses cost little.", "body", 26, INK, k.on(0, 1.8))
    c.text(MARGIN, 470, "With an agent", "bold", 27, INK, k.on(1))
    c.text(260, 470, "Each miss runs your agent command once.", "body", 26, INK, k.on(1))
    c.text(260, 510, "One inserted line in inline mode would mean 24 runs here.", "body", 26, STALE, k.on(1, .5))
    c.source("Wall time on a shared four-core Linux machine, Node 22.24. The agent path was read in source, not run.")


FILM = Film("engineering", "smithers-comments: one comment through check", [
    Scene("route", route, ["Follow one comment through check. First it is found, read and tested by fixed rules.",
                           "Then a cache decides whether slower judgement is needed."]),
    Scene("lexer", lexer, ["The lexer scans the file and gives each comment an id.",
                           "Ours is on line 10, column 1, so its id is c_10_1."]),
    Scene("region", region, ["Stage 1 collects up to five lines of code, stopping at the next declaration.",
                             "It then applies simple rules, such as mismatched parameter names."]),
    Scene("key", key, ["Next, ten fields are hashed into a cache key.",
                       "They include the id, the text and the code. This is the real key."]),
    Scene("flow", flow, ["With no stored verdict, the comment enters a Smithers flow.",
                         "The flow checks it and stores the answer for next time."]),
    Scene("verdict", verdict, ["This run used the built-in rules. An agent command can take their place.",
                               "The rules see true against false, so check reports an error and exits with 1."]),
    Scene("misses", misses, ["We measured the cache with 24 comments. One edited function costs one new check.",
                             Cue("One new line at the top rechecks all 24 in inline mode, and none in external mode.", .8)]),
    Scene("why", why, ["Inline ids contain the line number. Move the comment and its key changes too.",
                       "Sidecar comments are named after their function, so their keys hold."]),
    Scene("cost", cost, ["Results stay correct either way. Offline, the extra work is small.",
                         "With an agent command, every miss is another agent call."]),
])
