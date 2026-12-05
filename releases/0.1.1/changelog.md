---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language you list for outputs now gets its own files, not only the first. The first language keeps the usual paths, and each other language gets its own folder named for its language tag. Translations are checked against your voice rules and length limits.
- Blog post drafts in Ghost

  A new Ghost target saves the bundle's blog post as a draft in Ghost. It never publishes the post or emails it to members. You do that in Ghost. Re-runs update the same draft.
- Versions for each audience

  You can now write the same release as a support memo and as developer notes. Both are off by default, and you turn them on in the config. Files meant for your team never reach a public place.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes it came from. A sentence that nothing backs is flagged for you to review. Nothing is blocked or rewritten. The optional model check is skipped when AI is off.
- Short clips from release images and screenshots

  The bundle can now include short MP4 clips, vertical or square. They are made on your machine from release frames and screenshots, using your own ffmpeg. This is off by default and you turn it on in the video output settings.
- Monthly and quarterly roundups

  The new justshipped roundup command writes a roundup from your past reviewed releases. You pick a month, a quarter or your own date range. It writes a post, social posts, an email and images into a roundups folder in the bundle folder.
- Set release notes on a Google Play draft release

  A new Google Play target puts the bundle's Google Play text into the release notes of a draft release on a track. It never rolls out the release. You do that in Play Console. For now it handles one language, which you choose in the target settings.
- Agent skill for Claude Code and Codex

  The new --agent-skill option for justshipped init writes a skill file that teaches Claude Code and Codex how to run Just Shipped. It writes one copy for each agent into your project. Existing files block the write unless you pass --force.
- Learn your voice from your edits

  A voice profile is a short Markdown file of notes on how you write. You can write it by hand or learn it from your past edits. The model reads it when it writes. Nothing is learned or saved unless you ask.
- A local MCP server for coding agents

  justshipped mcp starts a local MCP server over stdin and stdout. An agent can check setup, generate a bundle, read and edit its files, redraw images and preview publishing. It has no publish tool, so publishing stays your step.
- Set What's New on the editable App Store version

  A new App Store target writes the bundle's App Store text into the What's New field of the version you are preparing. It never submits for review. For now it handles one locale, which you choose in the target settings.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words, so preview and ship restore them and redraw each image with its backdrop. A picture over 8 MiB, or past 32 MiB for the whole bundle, is left off with a warning.
- Regenerate all now remakes images too

  In the studio, **Rewrite with these choices** now redraws the images as well as the text, like the generate command does. It asks you to confirm first. Your own edits are kept.

## Fixed

- Codex runs ignore your global instructions

  The Codex provider no longer loads your global Codex instructions into release-writing runs. Each run uses a private temporary home and links only your login file. If Codex has no saved login file, run codex login.
- Thank each person once, fixed lines under Fixed

  A contributor is no longer thanked twice, once under their git name and once under their forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- The justshipped command survives npm publish

  The published npm package now keeps its justshipped command. npm 11 dropped the old path form, so running it through npx would have failed.
- Bug fixes and performance improvements.
