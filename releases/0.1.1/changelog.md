---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- New justshipped mcp server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin/stdout. Claude Code, Codex, Cursor or any MCP client can check setup, generate a bundle, read and edit its files, redraw images, preview publishing with a plan, and start the studio. The agent cannot publish; that stays with you, in the studio or with the publish command.
- Set release notes on a Google Play draft release

  A new play target writes the bundle's Google Play text into the release notes of a draft release on your track. It never creates a release and never rolls one out, so you still do that in Play Console. It handles one language for now, set by the language setting.
- Agent skill for Claude Code and Codex

  There is now an agent skill that teaches Claude Code and Codex how to run Just Shipped in a review-first way, and it stops after showing the publish plan. Run justshipped init --agent-skill to write it into your project. Existing files block the write unless you pass the --force option, and it never writes through a symlink.
- Learn your voice from your edits

  Just Shipped can now keep a voice profile, a short Markdown file of notes on how you write. You can write it by hand or have it learned from your edits to past release notes. The voice.profile setting points to it, and it defaults to a voice file next to your config file. It is added to model prompts, and nothing is learned or saved unless you ask.
- Set What's New on the editable App Store version

  A new app-store target writes the bundle's App Store text into the What's New field of the matching App Store Connect version. It only edits a version that has not been submitted, and it never submits for review. It handles one language for now, set by the locale setting.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words as well as the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.
- "Regenerate all" now remakes images too

  In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set up, the prompt warns that new pictures may cost money.

## Fixed

- Your global Codex AGENTS.md stays out of codex runs

  The codex provider no longer loads your global Codex AGENTS.md file, history, sessions or memories when it writes release notes. Each run uses a private temporary Codex home that only links to your login file. If no login file is found, the error tells you to run codex login.
- Each person is thanked once, and fixed lines sit under Fixed

  A contributor is no longer thanked twice under their git name and their forge login. "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog, instead of as loose lines.
- The command now survives publishing to npm

  The published npm package now keeps its command entry, so running it through npx works. Before, npm 11 dropped the entry when you published.
- Bug fixes and performance improvements.
