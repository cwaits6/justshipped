# Just Shipped 0.1.1

This release adds a lot. You can now build a changelog site, write outputs in every language, save drafts on many services, and drive Just Shipped from a coding agent. Publishing stays your step throughout.

## Changelog site and What's new widget

The new justshipped site command builds a static changelog site from your release bundles. Host it on any static host, such as GitHub Pages. It takes --out (output folder), --url, --base-path, --config and --json.

A small What's new widget lets your app show recent releases. The command prints its embed snippet.

## Outputs in every language

Every language listed in outputs.languages now gets its own outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its tag, such as fr. Translations get the same checks as the first language. The translation call counts against your model's token limit.

## justshipped mcp for coding agents

The new justshipped mcp command starts a local MCP server over stdin/stdout. Agents like Claude Code, Codex and Cursor can check setup, generate a bundle, edit its files, redraw images, preview publishing and start the studio. There is no publish tool, so you still publish yourself.

## Rank items by feature usage

Map your app's features to analytics events and to paths or labels in the rules.features setting. Items that touch much-used features then rank higher. A new posthog source reports the usage. Only aggregate counts are used.

## Monthly and quarterly roundups

The new justshipped roundup command combines several releases into one post, social posts, newsletter and images. Pick the range with --month, --quarter, or --from with an optional --to. It starts from your reviewed bundles, and your edits survive regeneration.

- The justshipped render command now accepts a roundup folder and redraws its images with no AI call.
- Roundup images can have a picture behind the words, from the command line and from **Regenerate all** in the studio. Edits you made to an image are kept.
- Roundups now show in the studio next to releases. They open on the same launch kit, refine and share screens. You can edit them, use **Regenerate all** or rewrite one piece, redraw images, and plan or publish. Targets that only work for releases are marked unavailable.

## Draft targets for blogs and newsletters

These targets save your content as a draft. You publish or send from the service.

- **devto**: saves your blog post as an unpublished article on dev.to. A re-run updates the draft and leaves the article alone once it is published.
- **hashnode**: saves your blog post as a draft on a Hashnode publication. A re-run updates the draft and leaves the post alone if it was published or scheduled.
- **wordpress**: saves your blog post as a draft through the REST API, using an Application Password. It leaves a post alone if it is no longer a draft. It has not been tested against a live site.
- **ghost**: saves your blog post as a draft through the Admin API. You publish it, and decide on emailing members, in Ghost. It can upload the share image if you turn on image upload in the target's settings.
- **resend, mailchimp and loops**: save your newsletter snippet as a draft. They never send, schedule or test-send, and they have not been tried against the live services.

## App store release text

- **app-store**: sets the What's New text on the App Store Connect version you are preparing. It never creates a version or submits for review. It handles one language for now, chosen with the locale setting.
- **play**: puts your Google Play text into the release notes of a draft release on a track. It never changes the release status or rollout, and it never creates a release. It handles one language for now, chosen with the language setting.

## Ticket sources

New jira and shortcut sources, plus GitHub Issues lookups in the GitHub source, resolve ticket references found in your changes, as Linear does. Only the tickets named are looked up. If two trackers claim one key, such as a Linear team and a Jira project, you get a warning and neither looks it up.

## Slack and Discord copy

Turn on the outputs.chat setting to get ready-to-paste announcements for Slack and Discord. Each follows that platform's format and size limit. This is copy only, and nothing is posted. Mentions like @everyone and @here are neutralized, and your own edits are kept.

## Versions for each audience

Turn on the outputs.versions setting to also write a support memo and developer notes for each release. Developer notes list breaking changes first. Files in the internal folder are kept out of public places. Both versions are off by default.

## Flags for unsupported sentences

Each sentence written for a release is checked against the changes behind it. Sentences with unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.

## Short video clips

Turn on the outputs.video setting to make vertical or square MP4 clips from your release images and screenshots. This uses your own ffmpeg, runs locally and is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.

## Learn your voice from your edits

A voice profile, set with the voice.profile setting, is added to what the model writes from. The justshipped voice learn command proposes one from your past edits, and its --write option saves it. Nothing is learned or saved unless you ask.

## Agent skill for Claude Code and Codex

A ready-made skill teaches coding agents to run Just Shipped review-first. The justshipped init --agent-skill option writes it into your project for Claude Code and Codex. Existing files are kept unless you add --force.

## Improvements

- The justshipped/<version> branch now carries the pictures behind the words. The preview and ship commands restore them, so images are drawn with their backdrops. Oversized pictures are left off with a warning.
- **Regenerate all** in the studio now redraws images as well as text, the same way the generate command does. **Rewrite with these choices** asks you to confirm first. Image edits you made are kept.

## Fixes

- The codex provider no longer picks up your personal Codex instructions file when writing release notes. Each run uses a private temporary Codex home. If you have no saved login, run codex login.
- A contributor is no longer thanked twice under a git name and a forge login.
- The generic and security lines now appear as the last bullets under Fixed in the changelog.
- The published npm package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped