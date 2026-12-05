# Just Shipped 0.1.1

This release adds a lot: review in the studio, a changelog site, roundups, an MCP server, and many new sources and targets. Here is what changed when you run the tool.

## Main changes

**Comments and approvals for each piece.** Your team can now comment on and approve each piece in the studio. Reviews stay on your computer by default, and no push carries them, including Push to release, preview and ship. A setting in the review config lets you share them on the release branch. If you require approval, publish skips pieces that are not approved. CI only sees approvals when sharing is on.

**Read post engagement from scheduler targets.** Scheduler targets can report impressions, likes, reposts, replies and clicks after you post. The counts are stored locally, and no audience text is kept. An off-by-default option in the outputs config feeds a short summary of past results into the next write and art prompts.

**Visual template editor.** Change an image template's layout, text slots and look in the studio, with a live preview and no code. Duplicate a built-in layout or start from the Card, Poster, Minimal or Summary starter, then save it to the repo.

**Feature usage ranks items.** Map app features to analytics events in the rules.features setting. Items touching much-used features can then rank higher. The new PostHog source reads aggregate counts only and records the usage in the release data.

**Newsletter drafts in Resend, Loops and Mailchimp.** The new Resend, Mailchimp and Loops targets save your newsletter snippet as a draft. They never send, schedule or test-send. They are untested against the live services.

**Resolve tickets from Jira, Shortcut and GitHub Issues.** The new Jira and Shortcut sources, plus GitHub Issues lookups, turn ticket references in your changes into linked ticket changes. Only the referenced tickets are looked up. If two trackers claim the same ticket key, such as a Linear team and a Jira project, you get a warning and it resolves in neither.

**Static changelog site and What's new widget.** The justshipped site command builds a static changelog from every release bundle. Options let you set the output folder, site URL, base path, config file and JSON output. Host the result on any static host. It also adds a small embeddable What's new element for your app. Only public items appear.

**Versions for each audience.** Turn on the outputs.versions setting to also write a support memo and developer notes. Both are off by default. Developer notes list breaking changes first. Internal files never go to public targets, the Release zip, the feed or the webhook text.

**Flag sentences no change supports.** Every sentence written for a release is now checked against the changes behind it. Unbacked numbers, claim words like "faster" or "all", and quoted names are flagged for review. An optional model check adds more. Nothing is blocked or rewritten. The option to skip the model check is --no-ai.

**Short clips from release images and screenshots.** Turn on outputs.video to make vertical and square MP4 clips from a title frame, top items, screenshots and an outro. It uses your own ffmpeg and no AI video model. It is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.

**Outputs for every language.** Every language listed under outputs.languages now gets its own outputs, not only the first. The first language keeps the plain paths. The others go under a folder named for the language tag. Translation is one write-model call per language and goes through the usual checks.

**Monthly and quarterly roundups.** The justshipped roundup command combines several releases into one post, social posts, email and images. Pick the range with --month, --quarter, or --from together with --to. It works from your reviewed bundles, edits included, and keeps security, embargoed and excluded changes out.

**Learn your voice from your edits.** A voice profile is a short Markdown note on how you write, set with the voice.profile setting. Write it by hand or learn it from your past edits. When a model writes, the profile is added to its prompts. Nothing is learned or saved unless you ask.

**A local MCP server for coding agents.** The justshipped mcp command starts a local MCP server over stdin and stdout. Claude Code, Codex, Cursor or any MCP client can check setup, generate, read and edit bundles, render, preview publishing and start the studio. There is no publish tool, so publishing stays your step.

## More new features

- **Error and crash impact for fixes.** The new Sentry source reads counts for Sentry issues named in a fix, so notes can say a crash hit about 1,200 people. Only counts are read, never titles, stacks or user data. If Sentry fails or the token is missing, you get a warning and the run goes on.
- **Render and picture backdrops for roundups.** The justshipped render command now accepts a roundup folder and redraws its images from their sidecars. Roundup images can also carry a picture backdrop, from the CLI and in the studio. The same per-run picture limit applies as for releases.
- **Slack and Discord announcement copy.** Turn on the Slack or Discord option under outputs.chat to get ready-to-paste announcements. This is copy only and nothing is posted. Mentions like @everyone are neutralized.
- **Blog post drafts in Hashnode, WordPress, dev.to and Ghost.** New targets for each of these save your blog post as a draft. They never publish or schedule, and on a re-run they update their own draft. A post you already published is left alone with a warning.
- **Roundups in the studio.** Roundups show next to releases and open on the same launch kit, refine and share screens. You can edit, regenerate, render, and plan or publish them. Targets that only work for releases show as unavailable.
- **Release notes on a Google Play draft release.** The new Google Play target sets your text as the release notes of a draft release on a track. It never creates a release or changes its status. It handles one language for now, set by the language setting.
- **Agent skill for Claude Code and Codex.** A ready-made skill teaches coding agents to run Just Shipped review-first. Run the init command with the --agent-skill option to write it into your project. It will not overwrite existing files unless you add --force.
- **What's New on the App Store version.** The new App Store target writes your text as the What's New text of an editable version in App Store Connect. It never creates a version or submits for review. It handles one locale for now, set by the locale setting.

## Improvements

- **Picture backdrops travel on the bundle branch.** A preview or a ship from the branch now redraws images with their backdrops. A picture over 8 MiB, or past 32 MiB per bundle, is left off with a warning.
- **Regenerate all now remakes images.** In the studio, Regenerate all (Rewrite with these choices) redraws the kit's images as well as its text, the same way the generate command does. It asks you to confirm first and warns about cost when an image model is set. Your own edits are kept.

## Fixes

- **False symlink refusals when publishing.** Publishing no longer refuses files that pass through no symlink. On macOS the old check could trip on hard links. The new check looks at each path entry and still refuses real symlinks.
- **Codex runs ignore your global AGENTS.md.** The Codex model provider no longer loads your global Codex instructions, history or memories into release writing. Each run uses a private temporary Codex home that is removed afterward. If no saved login is found, log in with the Codex CLI first.
- **Credit people once, fixed lines under Fixed.** A contributor is no longer thanked twice under both a git name and a forge login. The generic and security lines now appear as the last bullets under Fixed instead of loose sentences.
- **npm package keeps the command.** Publishing to npm no longer drops the command from the package, so running it with npx works.

Full project: https://github.com/cwaits6/justshipped