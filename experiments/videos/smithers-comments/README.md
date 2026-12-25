# smithers-comments videos

Three silent, captioned videos at 1280x720 and 30 fps, drawn with Pillow and encoded with ffmpeg.

| Video         | Story                                                                          |
| ------------- | ------------------------------------------------------------------------------ |
| `state`       | What is public on 25 December 2026, and what cannot be measured                |
| `product`     | Find, preview and fix a comment that no longer matches its code                |
| `engineering` | One comment through `check`, and why one inserted line can cause 24 new checks |

## Render

You need Python 3.10 or later, Pillow, and ffmpeg with libx264. Install the Inter and JetBrains Mono
fonts. `kit.py` lists the paths it tries. DejaVu Sans Mono can replace JetBrains Mono, but then run the
scene check, because the widths differ.

```sh
python3 render.py --out OUT                          # all three
python3 render.py --out OUT --video product          # one
python3 render.py --out OUT --video product --still 20   # one frame as PNG
```

`OUT` is any directory. Do not commit the MP4 files.

## Check

```sh
python3 checks/check_scenes.py --checkout PATH       # layout, caption speed, claims, code excerpts
python3 checks/check_videos.py OUT                   # size, duration, no audio, embedded captions
```

`PATH` is a smithers-comments checkout at the cited commit.

## Refresh the evidence

```sh
python3 scripts/capture_evidence.py --checkout PATH --work NEW_DIRECTORY
python3 scripts/capture_market.py --as-of 2026-12-25
```

The first command needs `pnpm install` in the checkout. It runs the real CLI with `--offline`, so it
contacts no model. The second reads public package registries. Several captions state numbers from these
files, and `check_scenes.py` fails when they disagree. `data/repository.json` is maintained by hand.

## Captions

Captions are drawn into the picture, embedded as a text track, and written to `captions/*.vtt` for a
later voiceover. If a player also shows the text track, the words appear twice, so turn it off there.
Caption text and timing live in the scene files. `python3 render.py --captions` rewrites the VTT files.

## Versions used

Python 3, Pillow 13.0.0, ffmpeg 6.1.1, Node 22.24.0, pnpm 12.30.1. Sources are in
[CITATIONS.md](CITATIONS.md).
