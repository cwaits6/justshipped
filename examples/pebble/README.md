# Pebble example

A complete setup for **Pebble**, an invented habit tracker (`example/pebble`, `https://pebble.example.com`), and the release bundle it produces.

| Path | What |
| --- | --- |
| [`justshipped.config.yaml`](justshipped.config.yaml) | Every section of the config: app, voice, brand, model, release, sources, rules, outputs, targets |
| [`voice/1.4.0.md`](voice/1.4.0.md) | A past note, listed under `voice.examples` as the style to match |
| [`brand/`](brand/) | Pebble's mark (`pebble-mark.svg`) and wordmark (`pebble-wordmark.svg`, and `pebble-wordmark-on-dark.svg` for dark backgrounds) |
| [`fonts/`](fonts/) | The heading font, Fraunces (SIL Open Font License, [`OFL-Fraunces.txt`](fonts/OFL-Fraunces.txt)) |
| [`app/`](app/) | A small static demo of the app: Today, streak levels and a check-in with a note. Plain HTML and CSS, no build step |
| [`screenshots/`](screenshots/) | The demo app captured at a phone's size, one PNG per screen |
| [`public/manifest.json`](public/manifest.json) | Pebble's web manifest. `justshipped brand` finds Pebble's colors in it |
| [`releases/2.0.0/`](releases/2.0.0/) | The sample bundle |

## The brand

| | |
| --- | --- |
| Ink (moss) | `#14302a` |
| Paper (sand) | `#f6eedf` |
| Accent (ember) | `#ff6f3c` |
| Heading font | Fraunces 72pt Soft SemiBold |
| Body font | Inter (the built-in default) |

Ink on paper has a contrast of 12.3:1, and ember on ink 5.1:1. The mark is three stacked stones on a moss tile, the top one ember: a streak you keep building. It is drawn to read at 48 px. All of it is set under `brand` in the config, so every image is drawn in Pebble's colors with its logo and heading font.

## The sample bundle

`releases/2.0.0/` is what `justshipped generate` writes for Pebble 2.0.0 with this config. The release has two features, one security fix and five internal changes (dependency updates, CI, tests):

- [`release.json`](releases/2.0.0/release.json): all eight changes, each with its audience, importance, what decided it, and why.
- [`changelog.md`](releases/2.0.0/changelog.md): the two features as items. The security fix appears only as "Security improvements."; the internal changes do not appear.
- [`post.md`](releases/2.0.0/post.md), [`social/`](releases/2.0.0/social/), [`store/`](releases/2.0.0/store/), [`email.md`](releases/2.0.0/email.md): the same release for each place it is announced.
- [`whats-new.json`](releases/2.0.0/whats-new.json) and [`feed.xml`](releases/2.0.0/feed.xml): for the site and the app.
- [`images/`](releases/2.0.0/images/): one image per social post at its platform's size (LinkedIn 1200×627, Instagram 1080×1350, Bluesky and Mastodon 1200×675, Product Hunt 1270×760), plus a header for the blog post and the newsletter. Each is drawn from the built-in `feature-card` template in Pebble's brand, with the streak levels screen in a phone frame, and has its sidecar. `screenshot-1.png` and `screenshot-2.png` are the two features' screenshots.

The text was written by a fake model with canned replies, so the bundle is the same on every run and needs no key. A test (`scripts/pebble-example.test.ts`) generates it again on every test run and fails when it differs from these files. With a real model the wording would differ; the files and their shape would not.

## How the screenshots get into the bundle

A real run takes screenshots of a running preview of the app with the `playwright` renderer (`outputs.screenshots` in the config). The test cannot start a browser or reach the network, so the screenshots are taken once and replayed:

1. `bun --conditions=source scripts/pebble-screenshots.ts` serves `app/` on a local port, points `PEBBLE_PREVIEW_URL` at it, and runs the real `playwright` renderer with this config's `outputs.screenshots` settings (390×844 at 2x) on `/`, `/streaks` and `/check-in`. It writes `screenshots/today.png`, `streaks.png` and `check-in.png`. It needs Playwright and Chromium, and is run by hand after the demo app changes.
2. In the test, the fake model gives each feature a route (`/streaks` for streak levels, `/check-in` for check-in notes). A stand-in renderer with the id `playwright` answers each route with the matching PNG from `screenshots/`, so the pipeline runs as it would with a browser and writes `images/screenshot-1.png` and `images/screenshot-2.png`.
3. The images are designed after the screenshots are taken, so each card's sidecar names its item's screenshot in a `screenshot` field, and `feature-card` draws it in a phone frame.

## Use it as a starting point

Copy `justshipped.config.yaml` to the root of your repository, change the app name, site, voice and brand, and remove what you do not need. The config points at files of this example: `voice/1.4.0.md`, `brand/pebble-mark.svg` and `fonts/Fraunces-SoftSemiBold.ttf`. Copy the `voice/`, `brand/` and `fonts/` folders too, or point those keys at your own files, or remove them. Set `PEBBLE_PREVIEW_URL` (renamed for your app) to a preview of your app for screenshots, or remove `outputs.screenshots`. Every key is optional. Then:

```sh
justshipped doctor
justshipped generate --dry-run
```

[`docs/config.md`](../../docs/config.md) explains every key.
