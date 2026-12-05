---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Roundups get render and picture backdrops

  justshipped render now accepts a roundup folder and redraws its images from their sidecars with no AI call. Roundup images can also have a picture behind the words, from the CLI and in the studio. Roundups also show in the studio next to releases, and the new justshipped roundup command builds a monthly, quarterly or date-range roundup from your reviewed releases.
- Slack and Discord announcement copy

  Turn on the slack or discord switch under the chat outputs in your config to get a ready-to-paste announcement file for each in the bundle. It is copy only, and nothing is posted. Mentions that would ping a whole channel are defused, and your edits are kept.
- Newsletter drafts in Resend, Loops and Mailchimp

  New resend, mailchimp and loops targets save the bundle's newsletter snippet as a draft. You send it from the service. These targets never send, schedule or test-send, and they have not been tested against the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  New jira, shortcut and github ticket sources sit beside Linear. They look up only the tickets named in your collected changes and add each one as a linked change. If two trackers claim the same key, you get a warning and that key is skipped.
- Static changelog site and What's new widget

  justshipped site builds a static changelog site from every release bundle, with a feed and a list of recent releases. It takes --out, --url, --base-path, --config and --json. The site also includes a small What's new widget you can embed in your app, and it only shows public content.
- Versions for each audience

  Turn on the versions outputs in your config to get a support memo and developer notes. Developer notes list breaking changes first, each with a reference. Files meant for your team never go to public targets, and security and embargoed changes stay out of both.
- Flag sentences no change supports

  Claim checks now compare each sentence in your first-language outputs with the changes it came from. Unsupported numbers, claim words and quoted names are flagged for review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  Turn on the video outputs in your config to make short vertical or square MP4 clips locally with your own ffmpeg. Clips are built from title, item and outro frames plus your screenshots. It is off by default and uses no AI video model or network.
- Outputs per language

  Every language you list under the languages outputs setting now gets its own set of outputs. The first language keeps the plain paths and the others go under a folder named for the language tag. Translations come from the first language's final text, with the same checks, and your edits are kept.
- Agent skill and local MCP server for coding agents

  justshipped init --agent-skill writes a skill for Claude Code and Codex into your project. The new justshipped mcp command starts a local MCP server so an agent can generate a bundle, edit its files, redraw images and preview publishing. The agent has no publish tool.
- Learn your voice from your edits

  A voice profile file, set by voice.profile and defaulting to justshipped.voice.md, now feeds the model's prompts. It can be written by hand or learned from the edits you made to past notes. Nothing is learned or saved unless you ask.
- Blog post drafts in Hashnode, WordPress, dev.to and Ghost

  New hashnode, wordpress, devto and ghost targets save your blog post as a draft. You publish it on the site yourself. On a re-run they update the draft, and leave a post alone if it was already published.
- Store text for Google Play and the App Store

  New play and app-store targets set your store text on a draft. The play target sets release notes on a draft release, and app-store sets What's New on the editable version. They never submit or roll out, and handle one language for now.

## Improved

- Regenerate all now remakes images too

  In the studio, Rewrite with these choices now redraws the kit's images along with the text, as the generate command does. It asks for confirmation first, and mentions possible cost when an image model is set. Your edits are kept.
- Picture backdrops now travel on the bundle branch

  The bundle branch now carries your backdrop pictures, so preview and ship redraw images with their backdrops. Pictures over 8 MiB, or past 32 MiB per bundle, are left off with a warning.

## Fixed

- Global Codex AGENTS.md no longer leaks into runs

  The codex provider now runs in a private temporary Codex home, so your own global AGENTS.md file is not loaded into release writing. It only links your login file, and the temporary folder is removed after each run.
- The justshipped command survives npm publish

  The published package now keeps its justshipped command, so running it with npx works. npm 11 had been dropping it from the package.
- Credit each person once and keep fixed lines under Fixed

  Contributors are no longer thanked twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog, instead of loose sentences.
- Bug fixes and performance improvements.
