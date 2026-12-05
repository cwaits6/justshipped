# Just Shipped 0.1.1

This release adds many new places to send your release content, a changelog site, roundups, and an MCP server for coding agents. It also fixes a few problems with Codex and npm.

## New commands

**The justshipped site command** builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. It also ships a dependency-free "What's new" element you can embed in your app. Serve the output from any static host, such as GitHub Pages.

**The justshipped roundup command** combines several releases into one post, with social posts, email and images. Pick a range with --month, --quarter, or --from and --to. It reads your reviewed bundles and keeps your edits. It leaves out security, embargoed and excluded changes.

**The justshipped mcp command** starts a local MCP server. Coding agents like Claude Code, Codex and Cursor can check setup, generate, read and edit bundles, redraw images and preview publishing. It runs over stdin/stdout only. There is no publish tool, so publishing stays your step.

## Writing and checking

- **Flagged sentences.** Every sentence written for a release is checked against the changes it came from. Unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.
- **Outputs per language.** Every output is now written in each language you list under your languages setting, not only the first. The first language keeps the plain paths. Other languages go in a folder named for the language tag, such as fr for French.
- **Versions for each audience.** You can write the same release as a support memo and as developer notes. Both are off by default. Turn them on in the config under outputs, then versions. Files meant for your team never go to public targets.
- **Voice profile.** A voice profile file is now added to the model's prompts when it writes. Set it with the voice profile setting. By default it sits beside your config. Write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.
- **Short clips.** Turn on the video output setting to get short vertical or square MP4 clips from your release images and screenshots. They are made locally with your own ffmpeg and need no network. It is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.

## Ticket sources

Jira, Shortcut and GitHub Issues now sit beside Linear. They look up only the tickets named in your collected changes and add each as a linked change. If two trackers claim the same ticket key, the run warns and skips that key for both.

## New publishing targets

All of these save drafts. You publish or send from the service itself.

- **Resend, Loops and Mailchimp** save the newsletter snippet as a draft. They never send, schedule or test-send. They were built from each service's API docs and not tested against the live services.
- **Hashnode** saves your blog post as a draft on a publication. It never publishes, schedules or submits for review.
- **WordPress** saves your blog post as a draft through the REST API. It was built from the API docs and not tested against a live site.
- **dev.to** saves your blog post as an unpublished article. On a re-run it updates its own draft. It leaves the article alone if you have since published it.
- **Ghost** saves your blog post as a draft through the Admin API. You publish it, and decide whether to email members, in Ghost. A post you already published or scheduled is left alone.
- **Google Play** puts your Google Play store text into the release notes of a draft release on a track. You roll it out in Play Console. It handles one language for now, set by the language setting. It never creates a release.
- **App Store** writes your App Store text as the What's New text of the version being prepared. You submit for review yourself. It handles one locale for now, set by the locale setting. It never creates a version.

## Studio

- Roundups now appear in the studio next to releases. They open on the same launch kit, refine and share screens. You can edit, regenerate, render images, and plan or publish them. Targets that only work for releases show as unavailable, with a reason.
- Rewrite with these choices now redraws the kit's images along with the text, the same way generate does. It asks you to confirm first. It notes that new pictures may cost money when an image model is set. Your own edits are kept.

## Agent setup

The init command has a new --agent-skill option. It writes a skill that teaches Claude Code and Codex how to run Just Shipped, review first. It won't overwrite existing files unless you pass --force, and it never writes through a symlink. The skill tells agents not to publish unless you ask.

## Fixes and smaller changes

- **Codex.** The Codex provider no longer loads your global Codex AGENTS.md into release writing. Each run uses a private temporary Codex home that only links to your login file. If there is no saved login, the error tells you to run codex login.
- **npm.** The published package now keeps its justshipped command, so running it with npx works. npm 11 was dropping it on publish.
- **Image backdrops.** The bundle branch now carries the pictures behind the words, so preview and ship redraw images with their backdrops. A picture over 8 MiB, or past 32 MiB per bundle, is left off with a warning.
- **Thanks and changelog.** A contributor is now thanked once, not under both their git name and forge login. In the changelog, the generic and security lines now appear as the last bullets in the Fixed section instead of loose sentences.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped