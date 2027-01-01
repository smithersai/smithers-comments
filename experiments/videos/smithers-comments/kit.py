"""Small drawing kit: a 1280x720 Pillow canvas, timed cues and layout auditing."""
import math
import pathlib
import re
from functools import lru_cache

from PIL import Image, ImageDraw, ImageFont

WIDTH, HEIGHT, FPS = 1280, 720, 30
STAGE_BOTTOM = 636          # captions own everything below this line
MARGIN = 56

PAPER = (247, 245, 239)
CARD = (255, 255, 255)
RULE = (214, 208, 194)
INK = (29, 36, 48)
MUTED = (91, 98, 110)
NOTE = (31, 112, 82)        # comment text, always
STALE = (190, 54, 38)       # wrong or refused
AMBER = (150, 92, 8)
BLUE = (38, 78, 156)
NOTE_TINT = (226, 239, 231)
STALE_TINT = (250, 226, 220)
BLUE_TINT = (227, 233, 246)

FONT_FILES = {
    "head": ["/usr/share/fonts/opentype/inter/InterDisplay-SemiBold.otf", "InterDisplay-SemiBold.otf"],
    "body": ["/usr/share/fonts/opentype/inter/Inter-Regular.otf", "Inter-Regular.otf"],
    "bold": ["/usr/share/fonts/opentype/inter/Inter-SemiBold.otf", "Inter-SemiBold.otf"],
    "mono": ["/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Regular.ttf", "JetBrainsMono-Regular.ttf",
             "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"],
    "monob": ["/usr/share/fonts/truetype/jetbrains-mono/JetBrainsMono-Bold.ttf", "JetBrainsMono-Bold.ttf",
              "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"],
}


@lru_cache(None)
def font(name, size):
    for candidate in FONT_FILES[name]:
        try:
            return ImageFont.truetype(candidate, size, layout_engine=ImageFont.Layout.BASIC)
        except OSError:
            continue
    raise SystemExit(f"No font for '{name}'. Install one of: {', '.join(FONT_FILES[name])}")


@lru_cache(4096)
def _mask(text, name, size):
    face = font(name, size)
    left, top, right, bottom = face.getbbox(text, anchor="ls")
    image = Image.new("L", (max(1, right - left + 2), max(1, bottom - top + 2)), 0)
    ImageDraw.Draw(image).text((1 - left, 1 - top), text, font=face, fill=255, anchor="ls")
    return image, left - 1, top - 1


@lru_cache(256)
def _round_mask(w, h, r):
    big = Image.new("L", (w * 4, h * 4), 0)
    ImageDraw.Draw(big).rounded_rectangle((0, 0, w * 4 - 1, h * 4 - 1), r * 4, fill=255)
    return big.resize((w, h), Image.LANCZOS)


def width(text, name, size):
    return font(name, size).getlength(text)


def ease(x):
    x = min(1.0, max(0.0, x))
    return 1 - (1 - x) ** 3


def mix(a, b, t):
    return tuple(round(p + (q - p) * t) for p, q in zip(a, b))


def lerp(a, b, t):
    return a + (b - a) * t


KEYWORDS = re.compile(
    r"//[^\n]*|\"[^\"]*\"|'[^']*'|`[^`]*`|\b(?:export|function|return|const|interface|if|else|for|of|continue|new)\b|\b\d[\d_]*\b")


def tokens(line):
    """Split a code line into (text, colour) runs. Block-comment lines are comment ink."""
    if re.match(r"\s*(/\*\*|\*)", line):
        return [(line, NOTE)]
    out, at = [], 0
    for hit in KEYWORDS.finditer(line):
        if hit.start() > at:
            out.append((line[at:hit.start()], INK))
        word = hit.group()
        out.append((word, NOTE if word.startswith("//") else AMBER if word[0] in "\"'`0123456789" else BLUE))
        at = hit.end()
    if at < len(line):
        out.append((line[at:], INK))
    return out


class Canvas:
    def __init__(self):
        self.image = Image.new("RGB", (WIDTH, HEIGHT), PAPER)
        self.draw = ImageDraw.Draw(self.image)
        self.cards = []      # (x0, y0, x1, y1) of every clearly visible panel
        self.boxes = []      # (x0, y0, x1, y1, text) of every clearly visible string

    # -- primitives -------------------------------------------------------
    def text(self, x, y, text, name="body", size=24, color=INK, alpha=1.0, align="left"):
        if alpha <= 0.01 or not text.strip():
            return x + width(text, name, size)
        w = width(text, name, size)
        x0 = x - w if align == "right" else x - w / 2 if align == "center" else x
        mask, dx, dy = _mask(text, name, size)
        if alpha < 0.995:
            mask = mask.point([round(v * alpha) for v in range(256)])
        px, py = round(x0) + dx, round(y) + dy
        self.image.paste(color, (px, py), mask)
        if alpha > 0.6:
            ink = mask.getbbox()
            if ink:
                self.boxes.append((px + ink[0], py + ink[1], px + ink[2], py + ink[3], text))
        return x0 + w

    def rect(self, x, y, w, h, fill, alpha=1.0, radius=0, outline=None):
        w, h = round(w), round(h)
        if alpha <= 0.01 or w < 1 or h < 1:
            return
        if outline:
            self.rect(x, y, w, h, outline, alpha, radius)
            self.rect(x + 1, y + 1, w - 2, h - 2, fill, alpha, max(0, radius - 1))
            return
        mask = _round_mask(w, h, radius) if radius else Image.new("L", (w, h), 255)
        if alpha < 0.995:
            mask = mask.point([round(v * alpha) for v in range(256)])
        self.image.paste(fill, (round(x), round(y)), mask)

    def dot(self, x, y, r, fill, alpha=1.0):
        self.rect(x - r, y - r, 2 * r, 2 * r, fill, alpha, radius=r)

    def arrow(self, points, color=INK, progress=1.0, weight=3, head=True):
        """Axis-aligned polyline that draws itself from the first point to the last."""
        if progress <= 0.01:
            return
        lengths = [math.dist(a, b) for a, b in zip(points, points[1:])]
        left, tip, direction = sum(lengths) * min(1, progress), points[0], (1, 0)
        for (a, b), length in zip(zip(points, points[1:]), lengths):
            if left <= 0:
                break
            part = min(1, left / length)
            tip = (lerp(a[0], b[0], part), lerp(a[1], b[1], part))
            direction = ((b[0] - a[0]) / length, (b[1] - a[1]) / length)
            half = weight / 2
            self.rect(min(a[0], tip[0]) - half, min(a[1], tip[1]) - half,
                      abs(tip[0] - a[0]) + weight, abs(tip[1] - a[1]) + weight, color)
            left -= length
        if head and progress > 0.15:
            size = 9
            patch = Image.new("L", (4 * 24, 4 * 24), 0)
            cx, cy, (ux, uy) = 48, 48, direction
            shape = [(cx + ux * size * 4, cy + uy * size * 4),
                     (cx - ux * 16 - uy * size * 3.2, cy - uy * 16 + ux * size * 3.2),
                     (cx - ux * 16 + uy * size * 3.2, cy - uy * 16 - ux * size * 3.2)]
            ImageDraw.Draw(patch).polygon(shape, fill=255)
            patch = patch.resize((24, 24), Image.LANCZOS)
            self.image.paste(color, (round(tip[0]) - 12, round(tip[1]) - 12), patch)

    # -- composites -------------------------------------------------------
    def title(self, text, alpha=1.0):
        self.text(MARGIN, 92, text, "head", 42, INK, alpha)

    def source(self, text, alpha=1.0):
        self.text(MARGIN, 616, text, "body", 18, MUTED, alpha)

    def card(self, x, y, w, h, alpha=1.0, fill=CARD, outline=RULE):
        self.rect(x, y, w, h, fill, alpha, radius=8, outline=outline)
        if alpha > 0.6:
            self.cards.append((x, y, x + w, y + h))

    def code_line(self, x, y, line, size=20, alpha=1.0):
        for text, color in tokens(line):
            x = self.text(x, y, text, "mono", size, color, alpha)
        return x

    def code(self, x, y, lines, size=20, leading=30, alpha=1.0):
        for i, line in enumerate(lines):
            self.code_line(x, y + i * leading, line, size, alpha(i) if callable(alpha) else alpha)

    def terminal(self, x, y, w, command, output, typed=1.0, shown=1.0, size=18, leading=28, colors=None):
        """A command and its captured output. `colors` maps a substring to an ink."""
        self.card(x, y, w, 52 + leading * len(output) + (14 if output else 0), fill=INK, outline=INK)
        end = self.text(x + 22, y + 35, "$ ", "monob", size + 1, (150, 205, 178))
        self.text(end, y + 35, command[:round(len(command) * typed)], "monob", size + 1, PAPER)
        for i, line in enumerate(output):
            color = next((c for key, c in (colors or {}).items() if key in line), (205, 209, 216))
            part = min(1, max(0, shown * len(output) - i))
            self.text(x + 22, y + 72 + i * leading, line, "mono", size, color, part)

    def box(self, x, y, w, h, title, sub=None, alpha=1.0, fill=CARD, outline=RULE, color=INK, size=20):
        self.card(x, y, w, h, alpha, fill, outline)
        middle = y + h / 2
        self.text(x + w / 2, middle + (7 if sub is None else -4), title, "monob", size, color, alpha, "center")
        if sub:
            self.text(x + w / 2, middle + 24, sub, "body", 18, MUTED, alpha, "center")


def wrap(text, name, size, limit):
    lines, current = [], ""
    for word in text.split():
        trial = f"{current} {word}".strip()
        if width(trial, name, size) > limit and current:
            lines.append(current)
            current = word
        else:
            current = trial
    return lines + [current]


class Cue:
    def __init__(self, text, hold=0.0):
        self.text = text
        # About 15 characters a second, never under three seconds.
        self.seconds = round(max(3.0, len(text) / 15.5 + 0.5) + hold, 2)
        self.start = self.end = 0.0


class Scene:
    FADE = 0.3

    def __init__(self, name, draw, cues, tail=0.35):
        self.name, self.draw, self.tail = name, draw, tail
        self.cues = [c if isinstance(c, Cue) else Cue(c) for c in cues]
        self.start = 0.0
        self.seconds = sum(c.seconds for c in self.cues) + tail


class Clock:
    """Progress helpers relative to the captions of one scene."""

    def __init__(self, scene, t):
        self.scene, self.t = scene, t

    def on(self, cue=0, delay=0.0, over=0.5):
        start = self.scene.cues[cue].start - self.scene.start
        return ease((self.t - start - delay) / over)


class Film:
    def __init__(self, slug, title, scenes):
        self.slug, self.title, self.scenes = slug, title, scenes
        at = 0.0
        for scene in scenes:
            scene.start = at
            for cue in scene.cues:
                cue.start, cue.end = at, at + cue.seconds
                at = cue.end
            at = scene.start + scene.seconds
        self.seconds = at

    @property
    def cues(self):
        return [cue for scene in self.scenes for cue in scene.cues]

    @property
    def frames(self):
        return round(self.seconds * FPS)

    def frame(self, index):
        t = index / FPS
        scene = next((s for s in reversed(self.scenes) if t >= s.start), self.scenes[0])
        local = t - scene.start
        canvas = Canvas()
        scene.draw(canvas, Clock(scene, local))
        shade = min(ease(local / Scene.FADE) if scene is not self.scenes[0] else 1,
                    ease((scene.seconds - local) / Scene.FADE) if scene is not self.scenes[-1] else 1)
        if shade < 0.995:
            canvas.image = Image.blend(Image.new("RGB", (WIDTH, HEIGHT), PAPER), canvas.image, shade)
        self._caption(canvas, t)
        return canvas

    def _caption(self, canvas, t):
        canvas.rect(0, STAGE_BOTTOM, WIDTH, HEIGHT - STAGE_BOTTOM, INK)
        cue = next((c for c in self.cues if c.start <= t < c.end), None)
        if cue is None:
            return
        lines = wrap(cue.text, "body", 25, 1060)
        if len(lines) > 2:
            raise ValueError(f"caption needs more than two lines: {cue.text}")
        top = 686 if len(lines) == 1 else 670
        for i, line in enumerate(lines):
            canvas.text(WIDTH / 2, top + i * 34, line, "body", 25, PAPER, align="center")

    def vtt(self):
        def stamp(s):
            ms = round(s * 1000)
            return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02}.{ms % 1000:03}"
        blocks = [f"{i}\n{stamp(c.start)} --> {stamp(c.end)}\n" + "\n".join(wrap(c.text, "body", 25, 1060))
                  for i, c in enumerate(self.cues, 1)]
        return "WEBVTT\n\n" + "\n\n".join(blocks) + "\n"


def data(name):
    import json
    return json.loads((pathlib.Path(__file__).resolve().parent / "data" / name).read_text(encoding="utf8"))
