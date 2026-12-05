# Just Shipped 0.1.1

This release adds multi-language output, roundups, new ways to hand off to stores and coding agents, and a few fixes to how Just Shipped runs.

## Outputs per language

Every language you list in the outputs.languages setting now gets its own release files, not only the first. The first language keeps the plain paths. Each other language gets a folder named for its language tag, such as fr for French.

A new translate step checks the results against your voice settings. It keeps the security line word for word.

## Monthly and quarterly roundups

The new justshipped roundup command builds a post, social posts, an email and images from your reviewed releases.

- Pick a range with --month, --quarter, or --from and --to.
- It reads bundles already on disk and skips hidden changes.
- It also takes --name, --dry-run, --no-ai, --fresh and --json.

## Set What's New on the editable App Store version

The new app-store target writes the bundle's App Store text into App Store Connect. It becomes the What's New text of the version being prepared.

It handles one language, set by the locale setting. It only edits versions that have not been submitted. It never submits for review.

## Set release notes on a Google Play draft release

The new play target puts the bundle's Google Play text into the release notes of a draft release on a track. It edits only one draft's notes, for the language you set. It never rolls anything out. You still release it in Play Console.

## Justshipped mcp, a local MCP server for coding agents

The new justshipped mcp command starts a local MCP server over stdin and stdout. A coding agent can use it to:

- check setup
- generate a bundle
- read and edit its files
- redraw images
- preview a publish

There is no publish tool, so sending to targets stays your step. Collected text is passed to the agent as untrusted data.

## Learn the owner's voice from their edits

A new voice profile, set with voice.profile, is a short Markdown file of notes on how you write. You can write it by hand or learn it from your edits to past release notes.

It is added to model prompts only when a model writes. Nothing is learned or saved unless you ask.

## Agent skill for Claude Code and Codex

A new agent skill teaches Claude Code and Codex a review-first way to run Just Shipped. It stops once the publish plan is shown.

The new --agent-skill option on justshipped init writes it into your project for both tools. Existing files block the write unless you pass --force. It never writes through a symlink.

## Picture backdrops on the bundle branch

The bundle branch for a version now carries the pictures behind the words, so preview and ship redraw each image with its backdrop. Pictures over the size limits are left off with a warning. That image is then drawn without its backdrop.

## "Regenerate all" remakes images too

"Regenerate all" in the studio, the **Rewrite with these choices** button, now redraws images as well as text, the same way the generate command does. It asks for confirmation first and keeps your edits. When an image model is set, it warns that new pictures may cost money.

## Fixes

- **Codex runs are cleaner.** The codex provider no longer pulls your global Codex instructions file, history, sessions or memories into release-writing runs. Each run gets a private temporary Codex home that links only your login file. It is removed afterward. If no login file is found, the error tells you to run codex login.
- **The npm package keeps its command.** The published package now keeps its justshipped command, so running it with npx works. npm 11 had dropped the command entry because of how its path was written.
- **Contributors are thanked once.** People are no longer thanked twice, once under a git name and once under a forge login.
- **Changelog order.** The generic and security lines now sit as the last bullets in the Fixed section. A Fixed section is added for them if there is none.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped