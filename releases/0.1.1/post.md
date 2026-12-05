# Just Shipped 0.1.1: agent control, store targets, and a few fixes

This release lets coding agents drive Just Shipped without publishing for you. It also adds two store targets, a voice profile, and fixes for codex runs, changelogs, and npx.

## New justshipped mcp server for coding agents

The justshipped mcp command starts a local MCP server over stdin/stdout. Claude Code, Codex, Cursor, or any MCP client can use it to:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview publishing with a plan
- start the studio

The agent cannot publish. That stays with you, in the studio or with the publish command.

## Agent skill for Claude Code and Codex

A new agent skill teaches Claude Code and Codex to run Just Shipped in a review-first way. It stops after showing the publish plan.

Run justshipped init --agent-skill to write it into your project. Existing files block the write unless you pass the --force option. It never writes through a symlink.

## Set What's New on the editable App Store version

The new app-store target writes the bundle's App Store text into the What's New field of the matching App Store Connect version.

- It only edits a version that has not been submitted.
- It never submits for review.
- It handles one language for now, set by the locale setting.

## Set release notes on a Google Play draft release

The new play target writes the bundle's Google Play text into the release notes of a draft release on your track.

- It never creates a release and never rolls one out. You still do that in Play Console.
- It handles one language for now, set by the language setting.

## Learn your voice from your edits

Just Shipped can now keep a voice profile: a short Markdown file of notes on how you write. Write it by hand, or have it learned from your edits to past release notes.

The voice.profile setting points to the file. It defaults to a voice file next to your config file. The profile is added to model prompts. Nothing is learned or saved unless you ask.

## Picture backdrops now travel on the bundle branch

The bundle branch now carries the pictures behind the words, not just the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size limits are left off, with a warning.

## "Rewrite with these choices" now remakes images too

In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set up, the prompt warns that new pictures may cost money.

## Fixes

- **Codex runs stay clean.** The codex provider no longer loads your global Codex AGENTS.md file, history, sessions, or memories when it writes release notes. Each run uses a private temporary Codex home that only links to your login file. If no login file is found, the error tells you to sign in with the codex login command.
- **Thanks are given once.** A contributor is no longer thanked twice, under their git name and their forge login.
- **Fixed lines sit under Fixed.** "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog, instead of as loose lines.
- **npx works again.** The published npm package now keeps its command entry. Before, npm 11 dropped the entry when you published.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped