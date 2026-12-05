---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It also gives you a small What's new widget to embed in your app. Host the output folder on any static host, such as GitHub Pages.
- Outputs in every language

  Every language listed under outputs in your config now gets its own outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its tag, like fr. Other languages are translated from the first language's final text and get the same checks.
- Read post engagement from scheduler targets

  Scheduler targets can now report how your social posts did: impressions, likes, reposts, replies and clicks. Only counts are stored, and only locally. An option to learn from engagement is off by default. Turn it on to feed past results into the next writing run.
- Visual template editor

  The studio can now edit image templates visually, with no code. You change the layout, text slots and look, and the result is saved as a data-only template. Four starters ship with it: Card, Poster, Minimal and Summary.
- Error and crash impact for fixes

  A new Sentry source lets notes say how many people an error reached when a fix names a Sentry issue. It reads counts only, never titles, stacks or user data. You set the host, organization, projects and a token variable. With no token it warns and the run goes on.
- Feature usage to rank items

  You can now tie app features to analytics events and to the paths or labels of changes in your config. Items that touch much-used features then rank higher. The new PostHog source reads usage counts only.
- Roundups in the CLI and studio

  The roundup command combines several releases into one kit over a month, quarter or date range. Roundups now show in the studio. The render command accepts a roundup folder, and roundup images can have picture backdrops.
- Newsletter drafts in Resend, Loops and Mailchimp

  New targets for Resend, Loops and Mailchimp save your newsletter snippet as a draft. You send it from there, because these targets never send or schedule. They were tested only against recorded payloads, not the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  New Jira and Shortcut sources look up the tickets your changes name. The GitHub source now resolves issue references too. If one project key matches two trackers, you get a warning and it resolves in neither.
- Post drafts on Hashnode

  A new Hashnode target saves your blog post as a draft on a Hashnode publication. You publish it on Hashnode. The token comes from an environment variable you name in settings, which defaults to the standard Hashnode token variable.
- Blog post drafts in WordPress

  A new WordPress target saves your blog post as a draft in WordPress. It never publishes, schedules or submits for review. It has not been tested against a live site.
- Article drafts on dev.to

  A new dev.to target saves your blog post as an unpublished article on dev.to. You publish it there. A re-run updates the same draft, and leaves it alone once it is published.
- Blog post drafts in Ghost

  A new Ghost target saves your blog post as a draft in Ghost. You publish it, and decide on emailing members, in Ghost. A re-run updates the draft, and leaves it alone if it was published or scheduled.
- Versions for each audience

  You can now write the same release for a support team or for developers. Both versions are off by default and set in the versions section of your outputs config. Support material never reaches public targets.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes it came from. Sentences nothing backs are flagged for a person to review, and nothing is blocked. An optional model check is skipped when you run with the no-AI option.
- Short clips from release images and screenshots

  You can now get short vertical or square MP4 clips made from your release images and screenshots. It is off by default and needs ffmpeg installed. It runs locally with no AI video model.
- Learn your voice from your edits

  A new voice profile holds short notes on how you write. The write and image-design prompts use it. Nothing is learned or saved unless you ask.
- Local MCP server for coding agents

  The new justshipped mcp command starts a local MCP server. A coding agent can use it to check setup, generate, edit and render a bundle, and preview publishing. It has no publish tool, so sending stays your step.
- Slack and Discord announcement copy

  You can now turn on ready-to-paste announcements for Slack and Discord in the chat section of your outputs config. It is copy only: nothing is posted. Mentions like @everyone are defused.
- Set release notes on a Google Play draft release

  A new Google Play target puts your Play text into the release notes of a draft release on a track. It never rolls anything out and never creates a release. It handles one language for now, set in its settings.
- Agent skill for Claude Code and Codex

  The init command has a new agent skill option. It writes a skill that teaches Claude Code and Codex how to run Just Shipped. The skill is review-first and never publishes unless you ask. Existing files block the write unless you force it.
- Set What's New on the editable App Store version

  A new App Store target writes your App Store text into App Store Connect as What's New for the version being prepared. It never submits for review. It handles one locale for now, set in its settings.

## Improved

- Carry picture backdrops on the bundle branch

  The bundle branch now carries the pictures behind your image words. Preview and ship restore them and redraw each image with its backdrop. Oversized pictures are left off with a warning.
- Regenerate all now remakes images too

  In the studio, Rewrite with these choices now redraws images as well as text, as the generate command does. It asks you to confirm first. Your own edits are kept.

## Fixed

- Keep the justshipped command in the npm package

  The published npm package now keeps the justshipped command. Before, npm 11 could drop it, so running it with npx would fail.
- Fix false symlink refusals when publishing

  Publishing no longer refuses files with a false "passes through a symlink" error, which showed up on macOS with Bun. The check now looks at each path entry instead of comparing resolved paths.
- Keep global Codex instructions out of codex runs

  The Codex provider no longer loads your global Codex instructions, history or memories into release writing. Each run gets a private temporary Codex home. If no saved login is found, the error tells you to log in to Codex first.
- Thank each person once

  A contributor is now thanked once, not twice under a git name and a forge login. The generic and security lines now sit at the end of the Fixed section of the changelog.
- Bug fixes and performance improvements.
