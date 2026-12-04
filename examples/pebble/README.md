# Pebble example

A complete setup for **Pebble**, an invented habit tracker (`example/pebble`, `https://pebble.example.com`), and the release bundle it produces.

| Path | What |
| --- | --- |
| [`justshipped.config.yaml`](justshipped.config.yaml) | Every section of the config: app, voice, brand, model, release, sources, rules, outputs, targets |
| [`voice/1.4.0.md`](voice/1.4.0.md) | A past note, listed under `voice.examples` as the style to match |
| [`templates/streak-card.tsx`](templates/streak-card.tsx) | A custom image template, listed under `outputs.social.image_templates` |
| [`public/manifest.json`](public/manifest.json) | Pebble's web manifest. `justshipped brand` finds Pebble's colors in it |
| [`releases/2.0.0/`](releases/2.0.0/) | The sample bundle |

## The sample bundle

`releases/2.0.0/` is what `justshipped generate` writes for Pebble 2.0.0 with this config. The release has two features, one security fix and five internal changes (dependency updates, CI, tests):

- [`release.json`](releases/2.0.0/release.json): all eight changes, each with its audience, importance, what decided it, and why.
- [`changelog.md`](releases/2.0.0/changelog.md): the two features as items. The security fix appears only as "Security improvements."; the internal changes do not appear.
- [`post.md`](releases/2.0.0/post.md), [`social/`](releases/2.0.0/social/), [`store/`](releases/2.0.0/store/), [`email.md`](releases/2.0.0/email.md): the same release for each place it is announced.
- [`whats-new.json`](releases/2.0.0/whats-new.json) and [`feed.xml`](releases/2.0.0/feed.xml): for the site and the app.
- [`images/`](releases/2.0.0/images/): one image per social post at its platform's size (LinkedIn 1200×627, Instagram 1080×1350, Bluesky and Mastodon 1200×675, Product Hunt 1270×760), plus a header for the blog post and the newsletter, all drawn from the custom template in Pebble's colors, each with its sidecar.

The text was written by a fake model with canned replies, so the bundle is the same on every run and needs no key. A test (`scripts/pebble-example.test.ts`) generates it again on every test run and fails when it differs from these files. With a real model the wording would differ; the files and their shape would not.

## Use it as a starting point

Copy `justshipped.config.yaml` to the root of your repository, change the app name, site, voice and colors, and remove what you do not need. The config points at two files of this example, `voice/1.4.0.md` and `templates/streak-card.tsx`: copy the `voice/` and `templates/` folders too, or remove `voice.examples` and `outputs.social.image_templates`. Every key is optional. Then:

```sh
justshipped doctor
justshipped generate --dry-run
```

[`docs/config.md`](../../docs/config.md) explains every key.
