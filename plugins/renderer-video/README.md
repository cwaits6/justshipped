# renderer-video

Optional short clips of a release: vertical (1080×1920, for Reels, Shorts and TikTok) and square (1080×1080, for LinkedIn and feeds), 15 to 30 seconds, made on this machine from the bundle's frames and screenshots. No AI video model and no network.

The plugin (kind `video`, id `ffmpeg`) runs [ffmpeg](https://ffmpeg.org/download.html), which you install yourself. Clips are never required: when ffmpeg is missing, the run warns once and the bundle is written without them.

## Setup

Install ffmpeg where the run happens:

```sh
brew install ffmpeg           # macOS
sudo apt-get install ffmpeg   # Debian, Ubuntu, GitHub Actions
```

```yaml
outputs:
  video:
    enabled: true
    shapes: [vertical, square]   # the default
    max_seconds: 30              # the default
    settings:
      ffmpeg_path: /usr/local/bin/ffmpeg   # optional; default `ffmpeg` on PATH
      timeout_ms: 120000                    # the default
```

`justshipped doctor` says whether ffmpeg is found. `justshipped render` makes the clips again from their sidecars.

## Safety

- ffmpeg is spawned with an argv array and no shell, with a minimal environment (no secrets).
- It runs in a temp folder of its own that holds only the frames, under numbered names, and writes `clip.mp4` there. The folder is removed afterwards.
- Every argument and the filter graph are fixed strings and numbers this plugin checks. No collected or model text is ever part of the command line.
- It is killed when `timeout_ms` passes or the run is cancelled.

## Tests

The unit tests run a fake ffmpeg program that records its argv, so they need no ffmpeg. The real clip is made by `src/e2e/clip.e2e.ts`, which the `video-clip` CI job runs after installing ffmpeg:

```sh
node node_modules/vitest/vitest.mjs run --config plugins/renderer-video/src/e2e/vitest.config.ts
```
