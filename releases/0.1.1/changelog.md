---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin/stdout. Coding agents like Claude Code, Codex or Cursor can check setup, generate a release bundle, read and edit its files, redraw images, preview what publishing would do, and start the studio. Agents cannot publish; that stays your step in the studio or with the publish command.
- Set What's New on the App Store version

  A new App Store target writes your bundle's App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions that are not submitted yet, skips the write if the text already matches, and never submits for review. It handles one language for now, the one you choose in the target's settings.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words along with the text files. When you preview or ship from the branch, those pictures are restored and each image is redrawn with its backdrop. Pictures over the size limits are left off with a warning.
- Regenerate all now remakes images too

  In the studio, "Regenerate all" (**Rewrite with these choices** on the release review screen) now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, mentions possible cost when an image model is set, and keeps your own edits.

## Fixed

- Codex runs ignore your global AGENTS.md

  The Codex provider no longer loads your global Codex AGENTS.md file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only to your login file. If no login file exists, the error tells you to log in with Codex first.
- The command now survives npm publish

  The published npm package keeps its command, so running it with npx works. npm 11 had been dropping the command entry on publish.
- Credits thank each person once, and fixed lines move under Fixed

  A contributor is no longer thanked twice under a git author name and a forge login. In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed section, instead of loose lines after the list.
- Bug fixes and performance improvements.
