---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Outputs per language

  Every language listed in outputs.languages now gets its own outputs, not just the first. The first language keeps its usual paths, and each other language goes in a folder named for its language tag. Other languages are translated from the finished first-language text, and that work counts against the model's token cap.
- Error and crash impact for fixes

  When a fix names a Sentry issue, the notes can say how many people the error reached. Only counts are read. If Sentry can't be reached, the run goes on with a warning.
- Feature usage to rank items

  The new rules.features setting maps app features to analytics events and to the paths or labels of changes. Items that touch much-used features can then rank higher. The new posthog source reports the usage counts.
- Slack and Discord announcement copy

  Turn on slack or discord under outputs.chat (both off by default) to get ready-to-paste announcement text for each. Nothing is posted. Mentions like @everyone are defused so a paste can't ping anyone.
- Newsletter drafts in Resend, Loops and Mailchimp

  New resend, mailchimp and loops targets save the newsletter text as a draft in each service. They never send, schedule or test-send. They are untested against the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  New Jira, Shortcut and GitHub Issues sources look up the tickets your changes name and add them as linked changes. If two trackers claim the same key prefix, you get a warning and that key is looked up in neither.
- Static changelog site and in-app What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. You can host the result anywhere static, such as GitHub Pages. A small "What's new" widget you can embed in your app comes with it.
- Versions for each audience

  Turn on the versions settings under outputs to write a support memo and developer notes from the same release. Developer notes list public changes only, breaking ones first. Both are off by default, and the team-only memo never reaches a public place.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes behind it. Sentences with unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  Turn on the video settings under outputs to make short vertical or square MP4 clips from release images and screenshots. They are made locally with an ffmpeg you install, and the feature is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.
- Monthly and quarterly roundups

  The new justshipped roundup command combines several releases into one post, social posts, email and images. Pick the range with --month, --quarter, or --from with an optional --to. It also takes --name, --dry-run, --no-ai, --fresh and --json. It starts from your reviewed notes, so your edits carry in.
- Learn your voice from your edits

  A new voice profile, set with the voice.profile setting, holds short notes on how you write. You can write it by hand or learn it from your past edits, and it is added to the model's prompts. Nothing is learned or saved unless you ask.
- Justshipped mcp, a local MCP server for coding agents

  The justshipped mcp command starts a local MCP server so a coding agent can check setup, generate a bundle, read and edit its files, redraw images and preview the publish plan. It has no publish tool, so publishing stays your step.
- Render command and picture backdrops for roundups

  The justshipped render command now accepts a roundup folder and redraws its images with no AI call. Roundup images can also have a picture behind the words, from the CLI and in the studio.
- Post drafts on Hashnode

  The new hashnode target saves your blog post as a draft on a Hashnode publication. It never publishes or schedules. By default it reads your access token from an environment variable, and you can point it at another one in the token_env setting.
- Blog post drafts in WordPress

  The new wordpress target saves your blog post as a draft through the WordPress REST API, using an Application Password. It never publishes or schedules, and it leaves a post alone once it is no longer a draft. It is untested against a live site.
- Article drafts on dev.to

  The new devto target saves your blog post as an unpublished dev.to article and updates that draft on a re-run. If the article is already published or scheduled, it is left alone with a warning.
- Show roundups in the studio

  Roundups now appear in the studio next to releases, with the same launch kit, refine and share screens. Edits you save are kept the next time you run the justshipped roundup command.
- Blog post drafts in Ghost

  The new ghost target saves your blog post as a draft in Ghost through the Admin API. You publish it, and decide whether to email it to members, in Ghost.
- Set release notes on a Google Play draft release

  The new play target puts your Google Play text into the release notes of a draft release on a track. It never creates a release or rolls one out, and it handles one language for now, chosen with the language setting.
- Agent skill for Claude Code and Codex

  The new --agent-skill option of justshipped init writes a skill into your project that teaches Claude Code and Codex how to run Just Shipped, review first. Existing files block the write unless you add --force.
- Set What's New on the editable App Store version

  The new app-store target writes your App Store text into the What's New field of the version being prepared. It never submits for review, and it handles one locale for now, chosen with the locale setting.

## Improved

- Make "Regenerate all" remake images too

  In the studio, **Rewrite with these choices** now redraws images as well as text, the same way the justshipped generate command does. It asks you to confirm first, and your own edits are kept.
- Carry picture backdrops on the bundle branch

  The bundle branch now carries the pictures behind the words, so the preview and ship commands redraw each image with its backdrop. A picture over the size limit is left off with a warning.

## Fixed

- Keep your global Codex instructions out of codex runs

  The codex provider no longer loads your global Codex instructions or history into release-writing runs. If Codex has no saved login file, the error now tells you to run codex login.
- Keep the justshipped command when publishing to npm

  The published npm package now keeps its justshipped command, so running it through npx works.
- Fix false symlink refusals when publishing

  Publishing no longer refuses files with a false "passes through a symlink" error, which could happen on macOS. Real symlinks are still refused.
- Thank each person once and keep fixed lines under Fixed

  A contributor is now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed in the changelog.
- Bug fixes and performance improvements.
