# Just Shipped 0.1.1: an MCP server for your coding agent, and an App Store target

This release lets coding agents drive Just Shipped and adds a target for App Store Connect. It also fixes image handling, the Codex provider, and the npm package.

## New: justshipped mcp command for coding agents

Run justshipped mcp to start a local MCP server. Claude Code, Codex, Cursor, or any MCP client can then drive Just Shipped.

An agent can:

- check your setup
- generate a bundle
- read and edit the bundle's files
- redraw images
- preview publishing
- start the studio

An agent cannot publish. Sending to targets stays your step, in the studio or with the justshipped publish command.

## New: app-store target sets What's New

The app-store target writes the bundle's App Store text into App Store Connect. It becomes the What's New text of the version you are preparing.

- It only edits a version that has not been submitted.
- It handles one language, which you set with the locale setting.
- It never submits for review.

## Improved: the bundle branch keeps picture backdrops

The bundle branch is named justshipped/ followed by the version. It now carries the pictures behind the words. When you preview and ship from the branch, each image is redrawn with its backdrop. Pictures over the size limits are left off, and you get a warning.

## Improved: Regenerate all redraws images

"Regenerate all" in the studio is the **Rewrite with these choices** button on the release review screen. It now remakes images as well as text, the same way the justshipped generate command does.

- It asks you to confirm first.
- It keeps your own edits.
- If an image model is set, it warns that new pictures may cost money.

## Fixed: Codex runs ignore your global AGENTS.md

The codex provider no longer loads your global Codex instructions, history, sessions, or memories when it writes release notes. Each run uses a private temporary Codex home that links only to your login file. If no login file exists, the error tells you to run codex login.

## Fixed: the npm package keeps its command

npm 11 dropped the entry for the justshipped command when publishing. The package would have had no command, and running it through npx would have failed. The entry is now written so npm keeps it.

## Fixed: credits and changelog

A person is no longer thanked twice, once under their git name and once under their forge login. The lines "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets in the Fixed section of the changelog, not as loose sentences.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped