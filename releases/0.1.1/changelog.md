---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Versions for each audience

  You can now write the same release for other readers: a support memo for support and sales, and developer notes for people who build on your app. Both are off by default; turn them on in the versions part of the outputs settings. Security, embargoed and excluded changes never reach either one.
- Flag sentences no change supports

  Claim checks now compare each sentence in your release text against the changes it came from. A sentence with an unbacked number, claim word like "faster" or "every", or quoted name is flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  You can now add optional vertical or square MP4 clips to the release bundle. They are made locally from still frames and screenshots with your own ffmpeg. They are off by default; turn them on in the video part of the outputs settings. There is no AI video model and no network access.
- Outputs per language

  Every language in the languages list of the outputs settings now gets its own full set of outputs, not only the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag, with the same file names inside.
- Monthly and quarterly roundups

  The new justshipped roundup command builds a post, social posts, email and images from your reviewed releases in a month, quarter or date range. Pick the range with --month, --quarter, or --from and --to. Your edits to a roundup survive regeneration.
- Set release notes on a Google Play draft release

  The new play target puts the bundle's Google Play text into the release notes of a draft release on a track. It never rolls out a release or creates one, so you still do that in Play Console. For now it handles one language, set by its language setting.
- Agent skill for Claude Code and Codex

  A new skill teaches Claude Code and Codex how to run Just Shipped. It follows a review-first flow and stops after showing the publish plan. Run justshipped init with the --agent-skill option to write it into your project. Existing files block the write unless you pass --force.
- Learn the owner's voice from their edits

  You can now keep a voice profile, a short Markdown file of notes on how you write. Set where it lives with the profile option under voice; by default it sits beside your config file. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server. A coding agent can use it to check setup, generate a bundle, read and edit its files, redraw images and preview publishing. It has no publish tool, so sending to targets stays your step. It talks over stdin and stdout only.
- Set What's New on the editable App Store version

  The new app-store target writes the bundle's App Store text into App Store Connect as the What's New text of the version being prepared. It only edits versions not yet submitted and never submits for review. For now it handles one language, set by its locale setting.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch for each version now carries the pictures behind the words, along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size caps are left off with a warning.
- Make "Regenerate all" remake images too

  "Regenerate all" in the studio (**Rewrite with these choices**) now redraws the kit's images as well as the text, the same way the generate command does. It first asks you to confirm, and notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The codex provider no longer loads your global Codex instructions file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only your saved login file. If you have no saved login, the error tells you to run codex login.
- Thank each person once and keep the fixed lines under Fixed

  Contributors are no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog instead of as loose sentences after the list.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had dropped the command entry from the package during publish.
- Bug fixes and performance improvements.
