---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Short video clips from release images

  You can now make short MP4 clips, vertical or square, from the release's images and screenshots. They are made on your machine with your own ffmpeg, use no AI video model, and are off by default. Turn them on in the video part of the outputs settings.
- Outputs in every language

  Every language you list in your outputs settings now gets its own release files, not just the first. The first language keeps the usual paths, and each other language writes into a folder named for its language tag.
- Monthly and quarterly roundups

  The new roundup command builds a post, social text and email from your past reviewed releases. Pick a month, a quarter, or a custom date range. Hidden changes stay hidden, and your edits survive a rerun.
- Set release notes on a Google Play draft release

  A new Google Play target puts the bundle's Google Play text into the release notes of a draft release on a track. It never rolls the release out; you still do that in Play Console. It handles one language for now.
- Learn your voice from your edits

  Just Shipped can now keep a voice profile, a short Markdown file of notes on how you write. Write it by hand or learn it from your past edits, and set where it lives in the voice settings. Nothing is learned or saved unless you ask.
- A local MCP server for coding agents

  Just Shipped can now run as a local MCP server, so a coding agent can check setup, generate a bundle, read and edit its files, redraw images, and preview publishing. The agent cannot publish; that stays your step.
- Set What's New on the editable App Store version

  A new App Store target writes the bundle's App Store text into the What's New field of the version being prepared in App Store Connect. It never submits for review, and it handles one locale for now.
- Agent skill for Claude Code and Codex

  There is now an agent skill that teaches Claude Code and Codex a review-first way to run Just Shipped. The init command can write it into your project when you ask for the agent skill.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words. Preview and ship restore them from the branch, so images are redrawn with their backdrops. Oversized pictures are left off with a warning.
- Regenerate all now remakes images too

  In the studio, "Regenerate all" (the **Rewrite with these choices** button) now redraws images as well as text, the same way a normal generation run does. It asks you to confirm first, and your own edits are kept.

## Fixed

- Global Codex instructions no longer leak into runs

  The Codex provider no longer loads your global Codex instructions file into release-writing runs. Each run now uses a private, temporary Codex home that is removed afterward; your login is linked, not copied.
- Each person thanked once, fixed lines under Fixed

  Contributors are no longer thanked twice under their git name and forge login. The generic and security lines now appear as the last bullets under the Fixed heading in the changelog instead of loose sentences.
- Bug fixes and performance improvements.
