---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from all your release bundles, with a feed and a list of recent releases. Options are --out, --url, --base-path, --config and --json. Any static host, such as GitHub Pages, can serve the result. It also adds a small What's new widget you can embed in your app.
- Error and crash impact for fixes

  A new sentry source reads the Sentry issue a fix names, so the notes can say how many people the error reached. It reads counts only and takes its token from the environment variable you name in token_env. If Sentry can't be read, you get a warning and the run carries on.
- Feature usage to rank items

  The new rules.features setting maps app features to analytics events, so changes that touch much-used features rank higher. A new posthog source supplies the usage counts. Only counts are read.
- Slack and Discord announcement copy

  Turn on outputs.chat and each release gets a Slack file and a Discord file, ready to paste. Nothing is posted for you. Each file fits its platform's format and length limit, and mentions like @everyone are defused.
- Newsletter drafts in Resend, Loops and Mailchimp

  New resend, loops and mailchimp targets save your newsletter text as a draft in each service. You send it from there; the targets never send or schedule. They were built from each service's API docs and have not been run against the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  New jira and shortcut sources, plus GitHub Issues support in the GitHub source, look up the tickets your commits and pull requests name. If one ticket key, such as PEB, is set for two trackers, you get a warning and it is looked up in neither.
- Versions for each audience

  The new outputs.versions setting writes a support memo and developer notes for each release. Both are off by default. Files in the internal folder never go to public targets.
- Flag sentences no change supports

  Claim checks now compare each written sentence to the changes behind it. Unsupported numbers, claim words and quoted names are flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  The new outputs.video setting makes vertical or square MP4 clips from release frames and screenshots, using ffmpeg on your machine. It is off by default. There is no AI video model and no network use.
- Outputs per language

  Every language listed in outputs.languages now gets a full set of outputs, not just the first. The first language keeps the plain paths. The others go under a folder named for their language tag, such as fr/.
- Monthly and quarterly roundups

  The new justshipped roundup command combines several releases into one post, social posts, email and images. Pick the range with --month, --quarter, or --from and --to. It reads your reviewed bundles, edits included, and collects nothing again.
- Learn the owner's voice from their edits

  A voice profile file, set by voice.profile and justshipped.voice.md by default, holds notes on how you write and is added to the model's prompts. You can write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.
- justshipped mcp, a local MCP server for coding agents

  The new justshipped mcp command lets a coding agent check setup, generate bundles, read and edit files, redraw images and preview publishing. It has no publish tool, so publishing stays your step. It talks over standard input and output only.
- Post drafts on Hashnode

  A new hashnode target saves your blog post as a draft on your Hashnode publication. You publish it there. The token comes from the environment variable you name in token_env.
- Blog post drafts in WordPress

  A new wordpress target saves your blog post as a draft through the WordPress REST API. You publish it in WordPress. It has not been tested against a live WordPress site.
- Article drafts on dev.to

  A new devto target saves your blog post as an unpublished dev.to article. On a re-run it updates its own draft and leaves a published one alone with a warning. The key comes from the environment variable you name in api_key_env.
- Show roundups in the studio

  Roundups now appear in the studio next to releases. You can open, edit, regenerate, render and plan or publish them on the same kit and refine screens. Targets that can't take a roundup show as unavailable, with the reason.
- Blog post drafts in Ghost

  A new ghost target saves your blog post as a draft in Ghost through the Admin API. You publish it, and decide on emailing members, in Ghost. A post already published or scheduled is left alone with a warning.
- Set release notes on a Google Play draft release

  A new play target puts your Google Play text into the release notes of a draft release on a Play track. It handles one language for now, set by the language setting. You roll out the release in Play Console, and the target never creates a release.
- Agent skill for Claude Code and Codex

  The new justshipped init --agent-skill option writes a skill into your project for Claude Code and Codex. It teaches agents to work review-first and never publish unless you ask. Existing files are kept unless you add --force.
- Set What's New on the editable App Store version

  A new app-store target writes your App Store text as the What's New text of a version that hasn't been submitted. You submit for review yourself. It handles one locale for now, set by the locale setting.

## Improved

- Render and picture backdrops for roundups

  justshipped render now accepts a roundup folder and redraws its images from their saved settings, with no AI call. Roundup images can also get a picture behind the words, from the command line and in the studio.
- Picture backdrops now travel on the bundle branch

  The bundle branch now carries the pictures behind the words, so preview and ship redraw images with their backdrops. A picture over 8 MiB, or past 32 MiB per bundle, is left off with a warning.
- Regenerate all now remakes images too

  In the studio, Rewrite with these choices now redraws the images as well as the text, as justshipped generate does. It asks you to confirm first, and your edits are kept.

## Fixed

- Global Codex AGENTS.md no longer leaks into runs

  The codex provider no longer loads your own global AGENTS.md from your Codex folder when writing release notes. Each run uses a private temporary Codex home that is removed afterwards. If Codex has no saved login, run codex login.
- The justshipped command now survives npm publish

  The published package now keeps its justshipped command, so npx justshipped works. npm 11 had been dropping it.
- Each person thanked once, fixed lines under Fixed

  A contributor is now credited once, not twice under a git name and a forge login. The lines Bug fixes and performance improvements. and Security improvements. now sit as bullets at the end of the Fixed section of the changelog.
- Bug fixes and performance improvements.
