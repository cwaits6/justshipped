# Just Shipped 0.1.1

This release lets coding agents run Just Shipped for you, adds roundups, and sends release notes straight to Google Play and the App Store. It also fixes a few problems with Codex and npm.

## New: justshipped mcp server for coding agents

The new justshipped mcp command starts a local MCP server over stdin/stdout. Claude Code, Codex, Cursor or any MCP client can use it to:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview publishing
- start the studio

The agent cannot publish. That stays your step, in the studio or with the publish command.

## New: monthly and quarterly roundups

The new roundup command builds notes from your reviewed releases. Pick a month, a quarter or a date range. It writes a post, social posts, an email and images into a roundups folder in your bundle directory.

It never collects again, and it leaves out changes you hid.

## New: set release notes on a Google Play draft release

The new play target puts the bundle's Google Play text into a draft release on a Google Play track as its release notes.

- It changes the notes for the one language you set.
- It never rolls out the release. You do that in Play Console.
- Text over 500 characters is refused.

## New: learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Write it by hand, or learn it from your edits to past notes. By default it sits beside your config file, named justshipped.voice.md.

When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.

## New: set What's New on the editable App Store version

The new app-store target writes the bundle's App Store text as the What's New text of the App Store version being prepared.

- It only edits a version that is not yet submitted.
- It only edits the one locale you set.
- It never submits for review.

## New: agent skill for Claude Code and Codex

A new skill teaches Claude Code and Codex how to run Just Shipped, step by step. It stops after showing the publish plan.

The init command's new agent-skill option writes the skill into your project for both agents. Existing files block the write unless you ask to overwrite them. It never writes through a symlink.

## Improved: bundle branch carries picture backdrops

The bundle branch for each version now holds the pictures behind the words. Preview and ship restore them and redraw each image with its backdrop. A picture over the size limit is left off the branch, and you get a warning.

## Improved: "Regenerate all" remakes images too

In the studio, **Rewrite with these choices** now redraws the kit's images as well as the text, the same way the generate command does. It asks you to confirm first, and your own edits are kept. If an image model is set, the prompt warns that new pictures may cost money.

## Fixed

- **Codex runs no longer read your global AGENTS.md.** The codex provider no longer loads your global Codex AGENTS.md, history, sessions or memories when it writes release notes. Each run uses a private temporary Codex home that links only to your login file. If Codex has no saved login file, the error tells you to log in with codex login.
- **The justshipped command survives npm publish.** The published package keeps its command-line tool, so running it with npx works. Before, npm 11 dropped the command entry when you published.
- **Each person is thanked once.** A contributor is no longer thanked twice under a git name and a forge login.
- **Fixed lines stay under Fixed in the changelog.** "Bug fixes and performance improvements." and "Security improvements." now sit at the end of the Fixed section instead of after the list.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped