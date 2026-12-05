---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out (output folder), --url, --base-path, --config and --json, and you can host the result on any static host, such as GitHub Pages. A small What's new widget lets your app show recent releases, and the command prints its embed snippet.
- Release outputs in every language

  Every language listed in outputs.languages now gets its own outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its tag, such as fr. Translations get the same checks as the first language, and the translation call counts against your model's token limit.
- justshipped mcp for coding agents

  The new justshipped mcp command starts a local MCP server over stdin/stdout. Agents like Claude Code, Codex and Cursor can check setup, generate a bundle, edit its files, redraw images, preview publishing and start the studio. There is no publish tool, so publishing stays your step.
- Rank items by feature usage

  Map your app's features to analytics events and to paths or labels in the rules.features setting. Items that touch much-used features then rank higher. A new posthog source reports the usage, and only aggregate counts are used.
- Render and picture backdrops for roundups

  The justshipped render command now accepts a roundup folder and redraws its images with no AI call. Roundup images can also have a picture behind the words, from the CLI and from Regenerate all in the studio. Edits you made to an image are kept.
- Slack and Discord announcement copy

  Turn on the outputs.chat setting to get ready-to-paste announcements for Slack and Discord, each in that platform's format and size limit. This is copy only, and nothing is posted. Mentions like @everyone and @here are neutralized, and your own edits are kept.
- Newsletter drafts in Resend, Loops and Mailchimp

  New resend, mailchimp and loops targets save your newsletter snippet as a draft. You send it from the service. These targets never send, schedule or test-send, and they have not been tried against the live services.
- Ticket sources for Jira, Shortcut and GitHub Issues

  New jira and shortcut sources, plus GitHub Issues lookups in the GitHub source, resolve ticket references found in your changes, as Linear does. Only the tickets named are looked up. If one key is claimed by two trackers, such as a Linear team and a Jira project, you get a warning and neither looks it up.
- Post drafts on Hashnode

  The new hashnode target saves your blog post as a draft on a Hashnode publication. You publish it on Hashnode. On a re-run it updates the draft, and it leaves the post alone if it was published or scheduled.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft through the REST API, using an Application Password. You publish it in WordPress. It leaves a post alone if it is no longer a draft, and it has not been tested against a live site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished article on dev.to. On a re-run it updates that draft, and it leaves the article alone once it is published. You publish it on dev.to.
- Roundups in the studio

  Roundups now show in the studio next to releases. They open on the same launch kit, refine and share screens. You can edit them, use **Regenerate all** or rewrite one piece, redraw images, and plan or publish. Targets that only work for releases are marked unavailable.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. You publish it, and decide on emailing members, in Ghost. It can also upload the share image if you turn on image upload in the target's settings.
- Versions for each audience

  Turn on the outputs.versions setting to also write a support memo and developer notes for each release. Developer notes list breaking changes first. Files in the internal folder are kept out of public places. Both versions are off by default.
- Flag sentences no change supports

  Each sentence written for a release is checked against the changes behind it. Sentences with unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.
- Short video clips from release images

  Turn on the outputs.video setting to make vertical or square MP4 clips from your release images and screenshots. This uses your own ffmpeg, runs locally and is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.
- Monthly and quarterly roundups

  The new justshipped roundup command combines several releases into one post, social posts, newsletter and images. Pick the range with --month, --quarter, or --from with an optional --to. It starts from your reviewed bundles, and your edits survive regeneration.
- Learn your voice from your edits

  A voice profile, set with the voice.profile setting, is added to what the model writes from. The justshipped voice learn command proposes one from your past edits, and its --write option saves it. Nothing is learned or saved unless you ask.
- What's New on the App Store version

  The new app-store target sets the What's New text on the App Store Connect version you are preparing. It never creates a version or submits for review. It handles one language for now, chosen with the locale setting.
- Release notes on a Google Play draft

  The new play target puts your Google Play text into the release notes of a draft release on a track. It never changes the release status or rollout, and it never creates a release. It handles one language for now, chosen with the language setting.
- Agent skill for Claude Code and Codex

  A ready-made skill teaches coding agents to run Just Shipped review-first. The justshipped init --agent-skill option writes it into your project for Claude Code and Codex. Existing files are kept unless you add --force.

## Improved

- Picture backdrops kept on the bundle branch

  The justshipped/<version> branch now carries the pictures behind the words. The preview and ship commands restore them, so images are drawn with their backdrops. Oversized pictures are left off with a warning.
- Regenerate all now remakes images

  Regenerate all in the studio now redraws images as well as text, the same way the generate command does. Rewrite with these choices asks you to confirm first. Image edits you made are kept.

## Fixed

- Your global Codex instructions stay out

  The codex provider no longer picks up your personal Codex instructions file when writing release notes. Each run uses a private temporary Codex home. If you have no saved login, run codex login.
- Credit people once, fixed lines under Fixed

  A contributor is no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it.
- Bug fixes and performance improvements.
