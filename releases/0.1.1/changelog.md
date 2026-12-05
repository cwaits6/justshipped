---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Set What's New on App Store Connect

  The new App Store target writes your bundle's App Store text as the What's New text of the version you are preparing. It only edits a version that has not been submitted, handles one language for now, and never submits for review.

## Improved

- Bundle branch now carries picture backdrops

  The bundle branch now also holds the pictures behind the words. When you run preview or ship from the branch, it restores them and redraws each image with its backdrop. Pictures over the size limits are left off, with a warning.

## Fixed

- "Regenerate all" now remakes images

  Rewrite with these choices in the studio now redraws the images as well as the text, the same way justshipped generate does. It asks you to confirm first, and your own edits are kept.
- Codex runs ignore your global AGENTS.md

  The codex provider no longer reads your global Codex AGENTS.md file, history, sessions or memories. Each run uses a private temporary Codex home that links only your login file. If Codex has no saved login, the error now tells you to run codex login.
- npm package keeps the justshipped command

  npm 11 dropped the justshipped command when publishing, so npx justshipped would have failed. The published package now keeps the command.
- Fixed credits and changelog layout

  Each contributor is now thanked once, not twice under a git name and a forge login. "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog.
- Bug fixes and performance improvements.
