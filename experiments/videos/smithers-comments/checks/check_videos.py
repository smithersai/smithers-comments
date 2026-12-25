#!/usr/bin/env python3
"""Inspect rendered MP4 files: python3 checks/check_videos.py OUT

Checks size, frame rate, duration, the absence of audio, embedded captions
against captions/*.vtt, and a clean full decode.
"""
import json
import pathlib
import re
import subprocess
import sys

HERE = pathlib.Path(__file__).resolve().parent.parent
sys.path.insert(0, str(HERE))
from render import VIDEOS, film  # noqa: E402


def run(*command):
    return subprocess.run(command, capture_output=True, text=True, check=True)


def cues(text):
    found = re.findall(r"(?:(\d+):)?(\d\d):(\d\d)\.(\d{3}) --> .*\n((?:.+\n?)+)", text)
    return [(int(h or 0) * 3600 + int(m) * 60 + int(s) + int(ms) / 1000, " ".join(body.split()))
            for h, m, s, ms, body in found]


def main():
    out, failed = pathlib.Path(sys.argv[1]), False
    for slug in VIDEOS:
        path = out / f"smithers-comments-{slug}.mp4"
        info = json.loads(run("ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)).stdout)
        kinds = [s["codec_type"] for s in info["streams"]]
        video = next(s for s in info["streams"] if s["codec_type"] == "video")
        decode = run("ffmpeg", "-v", "error", "-threads", "1", "-i", str(path), "-map", "0:v", "-f", "null", "-").stderr
        embedded = cues(run("ffmpeg", "-v", "error", "-i", str(path), "-map", "0:s:0", "-f", "webvtt", "-").stdout)
        sidecar = cues((HERE / "captions" / f"{slug}.vtt").read_text(encoding="utf8"))
        results = {
            "1280x720": (video["width"], video["height"]) == (1280, 720),
            "30 fps": video["r_frame_rate"] == "30/1",
            "every frame present": int(video["nb_frames"]) == film(slug).frames,
            "45 to 90 s": 45 <= float(video["duration"]) <= 90,
            "no audio": "audio" not in kinds,
            "h264 yuv420p": (video["codec_name"], video["pix_fmt"]) == ("h264", "yuv420p"),
            "decodes cleanly": not decode,
            "embedded captions match sidecar": len(embedded) == len(sidecar) and all(
                a[1] == b[1] and abs(a[0] - b[0]) < .05 for a, b in zip(embedded, sidecar)),
        }
        failed |= not all(results.values())
        bad = [name for name, ok in results.items() if not ok]
        print(f"{path.name}: {float(video['duration']):.3f} s, {video['nb_frames']} frames, "
              f"{path.stat().st_size / 1e6:.2f} MB, streams {kinds}, {len(embedded)} captions: "
              + ("ok" if not bad else "FAILED " + ", ".join(bad)))
    sys.exit(failed)


if __name__ == "__main__":
    main()
