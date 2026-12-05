---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language you list in the output languages setting now gets its own release files, not only the first. The first language keeps the usual paths, and each other language gets a folder named for its tag. Translations are checked against your voice rules, and the release record lists them.
- Flag sentences no change supports

  The tool now checks each sentence it writes against the changes it came from. It flags numbers, claim words like "faster" or "every", and quoted names that no change backs, so you can review them. Nothing is blocked or rewritten. An optional model check is skipped when you turn AI off.
- Short clips from release images and screenshots

  You can now add short vertical or square MP4 clips to the release bundle. They are made locally from your release frames and screenshots with your own ffmpeg. The feature is off by default; turn it on in the video settings under outputs.
- Monthly and quarterly roundups

  The new justshipped roundup command builds a post, social posts, an email and images from your past releases. Pick a month, a quarter, or a date range. It uses your reviewed bundles, keeps your edits on regeneration, and leaves out security, embargoed and excluded changes.
- Learn the owner's voice from their edits

  A new voice profile is a short Markdown file of notes on how you write. You can set its location in the profile setting under voice, and by default it sits beside your config file. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server so a coding agent can check setup, generate a bundle, read and edit its files, redraw images, preview publishing and start the studio. The agent cannot publish. That stays your step in the studio or with the publish command.
- Set release notes on a Google Play draft release

  A new Google Play target puts your Google Play text into the release notes of a draft release on a track. It changes nothing else and never rolls the release out. It handles one language for now, the one you set.
- Agent skill for Claude Code and Codex

  There is now an agent skill that teaches Claude Code and Codex a review-first way to run Just Shipped. A new option on the init command writes it into your project. The skill stops after showing the publish plan and never publishes on its own.
- Set What's New on the editable App Store version

  A new App Store target writes your App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions that have not been submitted, and you still submit for review. It handles one locale for now, the one you set.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch now carries the pictures behind the words as well as the text files. The preview and ship commands restore them and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- Make "Regenerate all" remake images too

  In the studio, "Regenerate all" (**Rewrite with these choices**) now redraws the images as well as the text, the same way the generate command does. It asks you to confirm first, and notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The codex provider no longer loads your global Codex AGENTS.md file, history or memories into release-writing runs. Each run uses a private temporary Codex home that only links to your login file. If no login file is found, the error now tells you to run codex login.
- Thank each person once and keep the fixed lines under Fixed

  Contributors are no longer thanked twice under their git name and their forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog instead of loose sentences.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so running it with npx works. npm 11 had been dropping the command entry when you published.
- Bug fixes and performance improvements.
