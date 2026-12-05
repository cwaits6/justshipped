---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Agent skill for Claude Code and Codex

  A new skill file teaches Claude Code and Codex how to run Just Shipped: check setup, preview, generate, review, and show a publish plan, then stop. Run justshipped init --agent-skill to write it into your project. It won't overwrite existing files unless you add the force option, and it never writes through a symbolic link.
- Learn your voice from your edits

  Just Shipped can now keep a voice profile, a short Markdown file of notes on how you write. Its location is set by the voice.profile setting, and by default it sits beside your config file. Write it by hand or learn it from edits you made to past release notes. Models see it only when they write, and nothing is learned or saved unless you ask.
- New mcp command for coding agents

  justshipped mcp starts a local MCP server over stdin/stdout. Agents such as Claude Code, Codex and Cursor can check setup, generate a bundle, read and edit its files, redraw images, preview publishing with a plan, and start the studio. There is no publish tool, so publishing stays with you.
- Set What's New on the editable App Store version

  A new app-store target writes your bundle's App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions that haven't been submitted, handles one language (set by the locale setting), and never submits for review.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words, next to the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.
- "Regenerate all" now remakes images too

  In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text, the same way justshipped generate does. It first asks you to confirm, notes that new pictures may cost money when an image model is set, and keeps your own edits.

## Fixed

- Codex runs no longer read your global AGENTS.md

  The codex provider now runs in a private, temporary Codex home, so your global Codex instructions, history and memories stay out of release-writing runs. Your saved login is linked in, and the temporary folder is removed after each run. If no login file exists, the error now tells you to run codex login.
- Each person thanked once, and generic lines moved under Fixed

  A contributor is no longer credited twice under a git name and a forge login. In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section instead of loose sentences after the list.
- The justshipped command now survives npm publish

  npm 11 dropped the command entry when publishing, which would have left the package without a justshipped command. The path is now written so npm keeps it, and npx justshipped works.
- Bug fixes and performance improvements.
