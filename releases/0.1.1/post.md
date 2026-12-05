# Just Shipped 0.1.1

This release adds a voice profile, an MCP server for coding agents, and an App Store Connect target. It also fixes an npm packaging bug that would have broken running the package with npx.

## Learn your voice from your edits

Just Shipped can now keep a voice profile. It is a short Markdown file of notes on how you write. You can write it by hand, or learn it from your edits to past release notes.

- The voice.profile setting points to the file. It defaults to justshipped.voice.md beside your config file.
- The profile is used only when a model writes.
- Nothing is learned or saved unless you ask.

## New justshipped mcp server for coding agents

The new justshipped mcp command starts a local MCP server. Claude Code, Codex, Cursor or any MCP client can then drive Just Shipped.

Agents can:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview what publishing would do
- start the studio

Agents cannot publish. That step stays with you, in the studio or with the justshipped publish command.

## Set What's New on the editable App Store version

The new app-store target writes your bundle's App Store text into App Store Connect. It becomes the What's New text of the version you are preparing.

- It only edits a version that has not been submitted.
- It never submits for review.
- For now it handles one language: the one set by the locale setting.

## Fixed: the justshipped command is kept when publishing to npm

The published npm package now keeps its justshipped command entry. Before, npm 11 dropped it, so running the package through npx would have failed.

## Bundle branch now carries picture backdrops

The bundle branch now holds the pictures behind the words, as well as the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Pictures over the size limits are left off the branch, with a warning.

## "Regenerate all" now remakes images too

In the studio, "Regenerate all" (**Rewrite with these choices**) now redraws the kit's images as well as its text. This matches what the generate command does.

- It asks you to confirm first.
- It warns that new pictures may cost money if an image model is set.
- Your own edits are kept.

## Fixed: Codex runs no longer read your global AGENTS.md

The codex provider no longer pulls your global Codex instructions file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home. It links only to your login file and is removed afterward. If no login file exists, the error tells you to run codex login.

## Fixed: thank each person once, and fixed lines stay under Fixed

Contributors are no longer thanked twice under a git name and a forge login. Commits tied to a pull or merge request are credited through that request.

In the changelog, "Bug fixes and performance improvements." and "Security improvements." now sit at the end of the Fixed section instead of floating after the list.

## Also in this release

Bug fixes and performance improvements.

Full project and source: https://github.com/cwaits6/justshipped