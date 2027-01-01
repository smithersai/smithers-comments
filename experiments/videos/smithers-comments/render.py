#!/usr/bin/env python3
"""Render the smithers-comments videos.

    python3 render.py --out OUT                     all three videos
    python3 render.py --out OUT --video state       one video
    python3 render.py --out OUT --video state --still 12.5   one PNG frame
    python3 render.py --captions                    rewrite captions/*.vtt only
"""
import argparse
import importlib
import pathlib
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
from kit import FPS, HEIGHT, WIDTH  # noqa: E402

VIDEOS = ("state", "product", "engineering")


def film(slug):
    return importlib.import_module(f"scenes.{slug}").FILM


def write_captions(slug):
    path = HERE / "captions" / f"{slug}.vtt"
    path.parent.mkdir(exist_ok=True)
    path.write_text(film(slug).vtt(), encoding="utf8")
    return path


def render(slug, out):
    movie, captions = film(slug), write_captions(slug)
    target = out / f"smithers-comments-{slug}.mp4"
    command = ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{WIDTH}x{HEIGHT}", "-r", str(FPS),
               "-i", "-", "-i", str(captions), "-map", "0:v", "-map", "1:s", "-an", "-threads", "1", "-c:v", "libx264",
               "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-c:s", "mov_text", "-metadata:s:s:0", "language=eng",
               "-metadata", f"title={movie.title}", "-map_metadata:s:v", "-1", "-fflags", "+bitexact", "-flags:v", "+bitexact",
               "-movflags", "+faststart", str(target)]
    encoder = subprocess.Popen(command, stdin=subprocess.PIPE)
    for index in range(movie.frames):
        encoder.stdin.write(movie.frame(index).image.tobytes())
    encoder.stdin.close()
    if encoder.wait():
        raise SystemExit(f"ffmpeg failed for {slug}")
    print(f"{target} {movie.frames} frames, {movie.seconds:.2f} s")


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--out", type=pathlib.Path)
    parser.add_argument("--video", choices=VIDEOS, action="append")
    parser.add_argument("--still", type=float, action="append", help="seconds; writes a PNG instead of a video")
    parser.add_argument("--captions", action="store_true")
    options = parser.parse_args()
    chosen = options.video or VIDEOS
    if options.captions:
        print(*map(write_captions, chosen), sep="\n")
        return
    if options.out is None:
        parser.error("--out is required")
    options.out.mkdir(parents=True, exist_ok=True)
    for slug in chosen:
        if options.still:
            for t in options.still:
                film(slug).frame(round(t * FPS)).image.save(options.out / f"{slug}-{t:06.2f}.png")
        else:
            render(slug, options.out)


if __name__ == "__main__":
    main()
