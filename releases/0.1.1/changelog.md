---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language you list in outputs.languages now gets its own release files, not only the first. The first language keeps the plain paths, and each other language gets a folder named for its language tag, such as fr. A new translate step checks the results against your voice settings and keeps the security line word for word.
- Monthly and quarterly roundups

  The new justshipped roundup command builds a post, social posts, an email and images from your reviewed releases. Pick a range with --month, --quarter, or --from and --to. It reads bundles already on disk, skips hidden changes, and also takes --name, --dry-run, --no-ai, --fresh and --json.
- Set release notes on a Google Play draft release

  The new play target puts the bundle's Google Play text into the release notes of a draft release on a track. It edits only one draft's notes, for the language you set, and never rolls anything out. You still release it in Play Console.
- Learn the owner's voice from their edits

  A new voice profile, set with voice.profile, is a short Markdown file of notes on how you write. You can write it by hand or learn it from your edits to past release notes. It is added to model prompts only when a model writes, and nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server over stdin and stdout. A coding agent can use it to check setup, generate a bundle, read and edit its files, redraw images and preview a publish. It has no publish tool, so sending to targets stays your step. Collected text is passed to the agent as untrusted data.
- Set What's New on the editable App Store version

  The new app-store target writes the bundle's App Store text into App Store Connect as the What's New text of the version being prepared. It handles one language, set by the locale setting, and only edits versions that have not been submitted. It never submits for review.
- Agent skill for Claude Code and Codex

  A new agent skill teaches Claude Code and Codex a review-first way to run Just Shipped. It stops once the publish plan is shown. The new --agent-skill option on justshipped init writes it into your project for both tools. Existing files block the write unless you pass --force, and it never writes through a symlink.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch for a version now carries the pictures behind the words. So preview and ship redraw each image with its backdrop. Pictures over the size limits are left off with a warning, and that image is then drawn without its backdrop.
- Make "Regenerate all" remake images too

  "Regenerate all" in the studio, the **Rewrite with these choices** button, now redraws images as well as text, the same way the generate command does. It asks for confirmation first, keeps your edits, and warns that new pictures may cost money when an image model is set.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The codex provider no longer pulls your global Codex instructions file, history, sessions or memories into release-writing runs. Each run gets a private temporary Codex home that links only your login file, and it is removed afterward. If no login file is found, the error tells you to run codex login.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so running it with npx works. npm 11 had dropped the command entry because of how its path was written.
- Thank each person once and keep the fixed lines under Fixed

  Contributors are now thanked once, not twice under a git name and a forge login. In the changelog, the generic and security lines now sit as the last bullets in the Fixed section, and a Fixed section is added for them if there is none.
- Bug fixes and performance improvements.
