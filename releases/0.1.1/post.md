# Just Shipped 0.1.1

This release adds a voice profile, an MCP server for coding agents, and an App Store target. It also fixes a packaging bug that could have left the published package without a justshipped command.

## Learn your voice from your edits

Just Shipped can now keep a voice profile. It is a short Markdown file of notes on how you write. You can write it by hand, or learn it from your edits to past release notes. The profile is added to model prompts.

Set its path with the voice.profile setting. Nothing is learned or saved unless you ask.

## New MCP server for coding agents

The new justshipped mcp command starts a local MCP server over stdin/stdout. Agents like Claude Code, Codex and Cursor can use it to:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview publishing
- start the studio

There is no publish tool. Publishing stays your step.

## Agent skill for Claude Code and Codex

A new skill teaches Claude Code and Codex a review-first way to run Just Shipped. It stops once it has shown the publish plan.

Run justshipped init with the new --agent-skill option to write the skill into your project for both agents. Existing files are kept unless you pass --force.

## Set What's New on the App Store version

A new App Store target writes your App Store text into App Store Connect. It becomes the What's New text of the version you are preparing.

- It only edits versions that are not yet submitted.
- It skips the write if the text already matches.
- It never submits for review.
- For now it handles one language: the one in your locale setting.

## Picture backdrops now travel on the bundle branch

The bundle branch now carries the pictures behind the words, along with the text files. When you preview or ship from the branch, Just Shipped restores them and redraws each image with its backdrop. Pictures over the size limits are left off, with a warning.

## "Regenerate all" now remakes images too

In the studio, **Rewrite with these choices** now redraws the images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set, the prompt warns that new pictures may cost money.

## Fixes

- **Codex runs stay clean.** The Codex provider no longer loads your global Codex AGENTS.md file, history, sessions or memories into release-writing runs. Each run gets a private, temporary Codex home that only links to your login file. If no login file exists, the error tells you to log in to Codex first.
- **The justshipped command survives npm publish.** npm 11 dropped the command entry when publishing. The path is now written so npm keeps it.
- **Contributors are credited once.** A contributor is no longer thanked twice under their git name and their forge login.
- **Fixed lines stay under Fixed.** In the changelog, "Bug fixes and performance improvements." and "Security improvements." now sit at the end of the Fixed section instead of after the list.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped