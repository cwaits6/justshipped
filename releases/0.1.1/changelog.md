---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Newsletter drafts in Resend, Loops and Mailchimp

  New Resend, Mailchimp and Loops targets save the bundle's newsletter snippet as a draft. You send it from the service; these targets never send, schedule or test-send. They were built from each service's API docs and not tested against the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  Three new ticket sources, Jira, Shortcut and GitHub Issues, sit beside Linear. They look up only the tickets named in your collected changes and add each as a linked change. If two trackers claim the same ticket key, the run warns and skips that key for both.
- Static changelog site and in-app What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. It also ships a dependency-free "What's new" element you can embed in your app, and you can serve the output from any static host, such as GitHub Pages.
- Versions for each audience

  You can now write the same release for your team: a support memo and developer notes. Both are off by default; turn them on in the config under outputs, then versions. Files meant for your team never go to public targets.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes it came from. Sentences with unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.
- Short clips from release images and screenshots

  Turn on the video output setting to get short vertical or square MP4 clips made locally from your release images and screenshots. It uses your own ffmpeg, needs no network and is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.
- Outputs per language

  Every output is now written in each language you list under your languages setting, not only the first. The first language keeps the plain paths. Other languages go under a folder named for the language tag, such as fr for French.
- Monthly and quarterly roundups

  The new justshipped roundup command combines several releases into one post, social posts, email and images. Pick a range with --month, --quarter, or --from and --to. It reads your reviewed bundles, keeps your edits, and leaves out security, embargoed and excluded changes.
- Justshipped mcp, a local MCP server for coding agents

  The justshipped mcp command starts a local MCP server so coding agents like Claude Code, Codex and Cursor can check setup, generate, read and edit bundles, redraw images and preview publishing. It runs over stdin/stdout only. There is no publish tool, so publishing stays your step.
- Post drafts on Hashnode

  The new Hashnode target saves your blog post as a draft on a Hashnode publication. You publish it on Hashnode. It never publishes, schedules or submits for review.
- Blog post drafts in WordPress

  The new WordPress target saves your blog post as a draft through the WordPress REST API. You publish it in WordPress. It was built from the API docs and not tested against a live site.
- Article drafts on dev.to

  The new dev.to target saves your blog post as an unpublished article. On a re-run it updates its own draft, and it leaves the article alone if you have since published it.
- Show roundups in the studio

  Roundups now appear in the studio next to releases and open on the same launch kit, refine and share screens. You can edit, regenerate, render images, and plan or publish them. Targets that only work for releases show as unavailable with a reason.
- Blog post drafts in Ghost

  The new Ghost target saves your blog post as a draft through the Admin API. You publish it, and decide whether to email members, in Ghost. A post you already published or scheduled is left alone.
- Set release notes on a Google Play draft release

  The new Google Play target puts your Google Play store text into the release notes of a draft release on a track. You roll the release out in Play Console. It handles one language for now, set by the language setting, and never creates a release.
- Agent skill for Claude Code and Codex

  The init command has a new --agent-skill option that writes a skill teaching Claude Code and Codex how to run Just Shipped, review first. It won't overwrite existing files unless you pass --force, and never writes through a symlink. The skill tells agents not to publish unless you ask.
- Learn the owner's voice from their edits

  A new voice profile file, set with the voice profile setting and kept by default beside your config, is added to the model's prompts when it writes. You can write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.
- Set What's New on the editable App Store version

  The new App Store target writes your App Store text as the What's New text of the version being prepared. You submit for review yourself. It handles one locale for now, set by the locale setting, and never creates a version.

## Improved

- Make "Regenerate all" remake images too

  In the studio, Rewrite with these choices now redraws the kit's images along with the text, the same way generate does. It asks you to confirm first, and notes that new pictures may cost money when an image model is set. Your own edits are kept.
- Carry picture backdrops on the bundle branch

  The bundle branch now carries the pictures behind the words, so preview and ship redraw images with their backdrops. A picture over 8 MiB, or past 32 MiB per bundle, is left off with a warning.

## Fixed

- Keep the user's global Codex AGENTS.md out of codex runs

  The Codex provider no longer loads your global Codex AGENTS.md into release writing. Each run now uses a private temporary Codex home that only links to your login file. If there is no saved login, the error tells you to run codex login.
- Keep the justshipped bin when publishing to npm

  The published npm package now keeps its command, so running it with npx works. npm 11 was dropping it on publish.
- Thank each person once and keep the fixed lines under Fixed

  A contributor is now thanked once, not under both their git name and forge login. In the changelog, the generic and security lines now appear as the last bullets in the Fixed section instead of loose sentences.
- Bug fixes and performance improvements.
