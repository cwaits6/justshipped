---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- New justshipped mcp command for coding agents

  justshipped mcp starts a local MCP server so Claude Code, Codex, Cursor or any MCP client can drive Just Shipped. The agent can check setup, generate a bundle, read and edit its files, redraw images, preview publishing and start the studio. It cannot publish, so sending to targets stays your step in the studio or with justshipped publish.
- New app-store target sets What's New

  The new app-store target writes the bundle's App Store text into App Store Connect as the What's New text of the version you are preparing. It only edits a version that has not been submitted, handles one language (set with the locale setting), and never submits for review.

## Improved

- Bundle branch now keeps picture backdrops

  The bundle branch (justshipped/<version>) now carries the pictures behind the words, so preview and ship from the branch redraw each image with its backdrop. Pictures over the size limits are left off and you get a warning.
- Regenerate all now redraws images

  "Regenerate all" in the studio, the **Rewrite with these choices** button on the release review screen, now remakes images as well as text, the same way justshipped generate does. It asks you to confirm first, keeps your own edits, and warns that new pictures may cost money when an image model is set.

## Fixed

- Codex runs ignore your global AGENTS.md

  The codex provider no longer loads your global Codex instructions, history, sessions or memories when it writes release notes. Each run uses a private temporary Codex home that links only to your login file. If no login file exists, the error tells you to run codex login.
- npm package keeps the justshipped command

  npm 11 dropped the bin entry for the justshipped command when publishing, so the package would have had no command and npx justshipped would fail. The entry is now written so npm keeps it.
- Credits thank each person once

  A person is no longer thanked twice under their git name and their forge login. The lines "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog instead of as loose sentences.
- Bug fixes and performance improvements.
