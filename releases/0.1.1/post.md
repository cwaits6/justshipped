# Just Shipped 0.1.1

This release adds a lot. You can now write in many languages, send drafts to more places, and write roundups across releases. A local MCP server and an agent skill are in too. The most important changes come first.

## Outputs per language

Every language in the outputs.languages setting now gets its own set of release files, not only the first. The first language keeps the plain paths. Each other language writes the same files under a folder named for its language tag.

## Monthly and quarterly roundups

The new justshipped roundup command writes a roundup of past releases. Pick the range with --month, --quarter or --from, with an optional --to. You get a post, social posts, an email and images. They are saved in a roundups folder in your bundle folder.

Roundups also show up in the studio next to releases. You can open, refine, regenerate, render, plan and publish them from the same screens.

## Versions for each audience

Turn on two extra versions of a release with the outputs.versions setting:

- **Support memo:** for support and sales.
- **Developer notes:** breaking changes first, each with a reference.

Both are off by default. The team-only memo never goes to a public place.

## Claim checks flag unsupported sentences

Claim checks now compare each sentence in your first-language outputs with the changes behind it. If no change backs a sentence, it is flagged for you to review. Nothing is blocked or rewritten.

## Blog drafts in Ghost and dev.to

- **ghost target:** saves your blog post as a draft in Ghost through the Admin API. Re-runs update the draft. It never publishes or emails the post, so you do both in Ghost.
- **devto target:** saves your blog post as an unpublished article on dev.to. Re-runs update the same draft. It never publishes, so you do that on dev.to.

## A local MCP server for coding agents

The new justshipped mcp command starts a local MCP server. A coding agent can check setup, generate a bundle, read and edit files, redraw images and preview publishing. It has no publish tool, so sending to targets stays your step.

## Agent skill for Claude Code and Codex

A new agent skill teaches Claude Code and Codex a review-first way to run Just Shipped. Run justshipped init with the --agent-skill option to write it into your project. It stops at the publish plan step and never publishes on its own.

## Learn your voice from your edits

A voice profile is a short Markdown file of notes on how you write. Point to it with the voice.profile setting. You can write it by hand or learn it from your past edits. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.

## Short video clips

Turn on the outputs.video setting to get short vertical or square MP4 clips in the bundle. They are made from release images and screenshots. They are made locally with your own ffmpeg, with no AI video model and no network access. The feature is off by default.

## Store release text

- **play target:** puts your Google Play text into the release notes of a draft release on a track. It never rolls the release out and never creates a release. It handles one language for now.
- **app-store target:** writes your App Store text into App Store Connect as the What's New text of a version that has not been submitted. It never submits for review. It handles one locale for now.

## Smaller improvements

- **Picture backdrops travel with the bundle branch.** The bundle branch now carries them along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Oversized pictures are left off with a warning.
- **"Regenerate all" now remakes images too.** In the studio, "Regenerate all" (**Rewrite with these choices**) redraws the images as well as the text, as the generate command does. It asks you to confirm first. It notes that new pictures may cost money when an image model is set.
- **Contributors are thanked once.** They are no longer listed twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped