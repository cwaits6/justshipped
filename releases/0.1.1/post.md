# Just Shipped 0.1.1

This release lets coding agents drive Just Shipped, pushes your App Store text to App Store Connect, and fixes a few rough edges in packaging and release-writing runs.

## Local MCP server for coding agents

The new justshipped mcp command starts a local MCP server over stdin/stdout. Agents like Claude Code, Codex or Cursor can:

- check your setup
- generate a release bundle
- read and edit its files
- redraw images
- preview what publishing would do
- start the studio

Agents cannot publish. That stays your step, in the studio or with the publish command.

## Set What's New on the App Store version

A new App Store target writes your bundle's App Store text into App Store Connect as the What's New text of the version you are preparing.

- It only edits versions that are not submitted yet.
- It skips the write if the text already matches.
- It never submits for review.
- It handles one language for now: the one you choose in the target's settings.

## Picture backdrops now travel on the bundle branch

The bundle branch now carries the pictures behind the words, not just the text files. When you preview or ship from the branch, those pictures are restored and each image is redrawn with its backdrop. Pictures over the size limits are left off, and you get a warning.

## Regenerate all now remakes images too

In the studio, "Regenerate all" (**Rewrite with these choices** on the release review screen) now redraws the kit's images as well as the text, the same way the generate command does.

- It asks you to confirm first.
- It mentions possible cost when an image model is set.
- It keeps your own edits.

## Codex runs ignore your global AGENTS.md

The Codex provider no longer loads your global Codex AGENTS.md file, history, sessions or memories into release-writing runs. Each run uses a private temporary Codex home that links only to your login file. If no login file exists, the error tells you to log in with Codex first.

## The command now survives npm publish

The published npm package keeps its command, so running it with npx works. npm 11 had been dropping the command entry on publish.

## Smaller fixes

- A contributor is no longer thanked twice under a git author name and a forge login.
- In the changelog, "Bug fixes and performance improvements." and "Security improvements." now appear as the last bullets under the Fixed section, instead of loose lines after the list.

Bug fixes and performance improvements.

Full details: https://github.com/cwaits6/justshipped