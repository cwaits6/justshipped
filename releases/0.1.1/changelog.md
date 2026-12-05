---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Learn your voice from your edits

  Just Shipped can now keep a voice profile, a short Markdown file of notes on how you write. You can write it by hand or learn it from your edits to past release notes, and it is added to model prompts. Set its path with the voice.profile setting. Nothing is learned or saved unless you ask.
- New MCP server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin/stdout. Agents like Claude Code, Codex and Cursor can check setup, generate a bundle, read and edit its files, redraw images, preview publishing, and start the studio. There is no publish tool, so publishing stays your step.
- Agent skill for Claude Code and Codex

  A new skill teaches Claude Code and Codex a review-first way to run Just Shipped, and it stops once it has shown the publish plan. The new --agent-skill option on justshipped init writes it into your project for both agents. Existing files are kept unless you pass --force.
- Set What's New on the App Store version

  A new App Store target writes your App Store text into App Store Connect as the What's New text of the version you are preparing. It only edits versions that are not yet submitted, skips the write if the text already matches, and never submits for review. For now it handles one language, the one in your locale setting.

## Improved

- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words along with the text files. Previewing and shipping from the branch restore them and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.
- "Regenerate all" now remakes images too

  In the studio, **Rewrite with these choices** now redraws the images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set, the prompt warns that new pictures may cost money.

## Fixed

- Your global Codex AGENTS.md stays out of runs

  The Codex provider no longer loads your global Codex AGENTS.md file, history, sessions or memories into release-writing runs. Each run gets a private, temporary Codex home that only links to your login file. If no login file exists, the error tells you to log in to Codex first.
- The justshipped command now survives npm publish

  npm 11 dropped the command entry when publishing, which would have left the published package without a justshipped command. The path is now written so npm keeps it.
- Credit each person once, and keep fixed lines under Fixed

  A contributor is no longer thanked twice under their git name and their forge login. In the changelog, "Bug fixes and performance improvements." and "Security improvements." now sit at the end of the Fixed section instead of after the list.
- Bug fixes and performance improvements.
