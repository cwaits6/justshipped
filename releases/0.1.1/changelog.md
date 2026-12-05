---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language listed in the outputs.languages setting now gets its own set of release files, not only the first. The first language keeps the plain paths. Each other language writes the same files under a folder named for its language tag.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to. Re-runs update the same draft. It never publishes, so you still do that on dev.to.
- Show roundups in the studio

  Roundups now appear in the studio next to releases. You can open, refine, regenerate, render, plan and publish them from the same screens.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. Re-runs update the draft. It never publishes or emails the post, so you do both in Ghost.
- Versions for each audience

  You can now turn on two extra versions of a release with the outputs.versions setting. The support memo is for support and sales. The developer notes list breaking changes first, each with a reference. Both are off by default, and the team-only memo never goes to a public place.
- Flag sentences no change supports

  Claim checks now compare each sentence in your first-language outputs with the changes behind it. A sentence that no change backs is flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  Turn on outputs.video to get short vertical or square MP4 clips in the bundle. They are made locally with your own ffmpeg, with no AI video model and no network access. The feature is off by default.
- Monthly and quarterly roundups

  The new justshipped roundup command writes a roundup of past releases for a month, a quarter or a date range. Pick the range with --month, --quarter or --from, with an optional --to. The output is a post, social posts, an email and images, saved in a roundups folder in your bundle folder.
- Learn the owner's voice from their edits

  A new voice profile is a short Markdown file of notes on how you write, set with voice.profile. You can write it by hand or learn it from your past edits. When a model writes, the profile is added to its prompts, and nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server so a coding agent can check setup, generate a bundle, read and edit files, redraw images and preview publishing. It has no publish tool, so sending to targets stays your step.
- Set release notes on a Google Play draft release

  The new play target puts your Google Play text into the release notes of a draft release on a track. It never rolls the release out and never creates a release. It handles one language for now.
- Agent skill for Claude Code and Codex

  A new agent skill teaches Claude Code and Codex a review-first way to run Just Shipped. Run justshipped init --agent-skill to write it into your project. It stops at publish --plan and never publishes on its own.
- Set What's New on the editable App Store version

  The new app-store target writes your App Store text into App Store Connect as the What's New text of a version that has not been submitted. It never submits for review. It handles one locale for now.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch now carries the picture backdrops along with the text files. The preview and ship commands restore them from the branch and redraw each image with its backdrop. Oversized pictures are left off with a warning.
- Make "Regenerate all" remake images too

  In the studio, "Regenerate all" (**Rewrite with these choices**) now redraws the images as well as the text, as justshipped generate does. It first asks you to confirm, and notes that new pictures may cost money when an image model is set.

## Fixed

- Thank each person once and keep the fixed lines under Fixed

  Contributors are now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- Bug fixes and performance improvements.
