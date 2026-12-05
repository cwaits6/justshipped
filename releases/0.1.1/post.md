# Just Shipped 0.1.1

This release adds a changelog site, multi-language outputs, many new publishing targets, and more ways to check and rank what you ship.

## Biggest changes

**Static changelog site and What's new widget.** The new justshipped site command builds a static changelog site from your release bundles. It also gives you a small What's new widget to embed in your app. Host the output folder on any static host, such as GitHub Pages.

**Outputs in every language.** Every language listed under outputs in your config now gets its own outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its tag, like fr for French. Other languages are translated from the first language's final text and get the same checks.

## Also important

**The npm package keeps the justshipped command.** npm 11 could drop it, so running it with npx would fail. That is fixed.

**Flag sentences no change supports.** Every sentence written for a release is checked against the changes it came from. Sentences nothing backs are flagged for a person to review. Nothing is blocked. An optional model check is skipped when you run with the no-AI option.

**Versions for each audience.** You can write the same release for a support team or for developers. Both versions are off by default. You set them in the versions section of your outputs config. Support material never reaches public targets.

**Draft targets for blogs and newsletters.** Each of these saves a draft. You publish or send from the service itself.
- **Ghost:** saves a blog post as a draft. A re-run updates it, and leaves it alone if it was published or scheduled.
- **dev.to:** saves an unpublished article. A re-run updates the same draft, and leaves it alone once it is published.
- **Hashnode:** saves a draft on a publication. The token comes from an environment variable you name in settings.
- **WordPress:** saves a draft. It never publishes, schedules or submits for review. Not tested against a live site.
- **Resend, Loops and Mailchimp:** save your newsletter snippet as a draft. They never send or schedule. Tested only against recorded payloads, not the live services.

**Ticket and crash context.**
- New Jira and Shortcut sources look up the tickets your changes name. The GitHub source now resolves issue references too. If one project key matches two trackers, you get a warning and it resolves in neither.
- A new Sentry source lets notes say how many people an error reached when a fix names a Sentry issue. It reads counts only. With no token it warns and the run goes on.

**Usage and engagement.**
- You can tie app features to analytics events and to the paths or labels of changes in your config. Items that touch much-used features rank higher. The new PostHog source reads usage counts only.
- Scheduler targets can report impressions, likes, reposts, replies and clicks for your social posts. Only counts are stored, and only locally. The option to learn from engagement is off by default.

**Roundups.** The roundup command combines several releases into one kit over a month, quarter or date range. Roundups now show in the studio. The render command, which redraws a bundle's images, accepts a roundup folder, and roundup images can have picture backdrops.

**Visual template editor.** The studio can edit image templates visually, with no code. The result is saved as a data-only template. Four starters ship with it: Card, Poster, Minimal and Summary.

**Short clips.** You can get short vertical or square MP4 clips from your release images and screenshots. It is off by default and needs ffmpeg installed. It runs locally with no AI video model.

**Learn your voice from your edits.** A new voice profile holds short notes on how you write. The write and image-design prompts use it. Nothing is learned or saved unless you ask.

**Local MCP server.** The justshipped mcp command starts a local MCP server. A coding agent can use it to check setup, generate, edit and render a bundle, and preview publishing. It has no publish tool, so sending stays your step.

## Smaller additions

- **Slack and Discord copy:** turn on ready-to-paste announcements in the chat section of your outputs config. Nothing is posted. Mentions like @everyone are defused.
- **Google Play:** a new target sets the release notes of a draft release on a track. It never rolls anything out or creates a release. One language for now.
- **App Store:** a new target writes What's New for the version being prepared in App Store Connect. It never submits for review. One locale for now.
- **Agent skill:** the init command, which sets up a project, has a new agent skill option. It writes a skill that teaches Claude Code and Codex how to run Just Shipped. It is review-first and never publishes unless you ask. Existing files block the write unless you force it.

## Improvements and fixes

- The bundle branch now carries the pictures behind your image words. Preview and ship restore them and redraw each image with its backdrop. Oversized pictures are left off with a warning.
- In the studio, Rewrite with these choices now redraws images as well as text. It asks you to confirm first. Your own edits are kept.
- Publishing no longer refuses files with a false "passes through a symlink" error, which showed up on macOS with Bun.
- The Codex provider no longer loads your global Codex instructions, history or memories into release writing. If no saved login is found, the error tells you to log in to Codex first.
- A contributor is now thanked once, not twice under a git name and a forge login. The generic and security lines now sit at the end of the Fixed section of the changelog.

More at https://github.com/cwaits6/justshipped.