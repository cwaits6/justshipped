# Just Shipped 0.1.1: more languages, more places to draft, and a roundup command

This release adds a lot. Every output can now be written in several languages, and release notes can draw on your trackers, error counts and usage data. Drafts can go to more services, and you can build a changelog site. Nothing here publishes for you.

## Outputs per language

Every language listed in the outputs.languages setting now gets its own outputs, not just the first. The first language keeps its usual paths. Each other language goes in a folder named for its language tag. Other languages are translated from the finished first-language text. That work counts against the model's token cap, so watch the cap if you add many.

## Better inputs for your notes

- **Tickets:** New Jira, Shortcut and GitHub Issues sources look up the tickets your changes name and add them as linked changes. If two trackers claim the same key prefix, you get a warning and that key is looked up in neither.
- **Error impact:** When a fix names a Sentry issue, the notes can say how many people the error reached. Only counts are read. If Sentry can't be reached, the run goes on with a warning.
- **Feature usage:** The new rules.features setting maps app features to analytics events and to the paths or labels of changes. Items that touch much-used features can rank higher. The new posthog source reports the usage counts.

## New outputs

- **Roundups:** The new justshipped roundup command combines several releases into one post, social posts, email and images. Pick the range with --month, --quarter, or --from with an optional --to. It also takes --name, --dry-run, --no-ai, --fresh and --json. It starts from your reviewed notes, so your edits carry in.
- **Changelog site:** The new justshipped site command builds a static changelog site from your release bundles. It takes --out, --url, --base-path, --config and --json. Host it anywhere static, such as GitHub Pages. A small "What's new" widget you can embed in your app comes with it.
- **Versions for each audience:** Turn on the versions settings under outputs to write a support memo and developer notes from the same release. Developer notes list public changes only, breaking ones first. Both are off by default, and the team-only memo never reaches a public place.
- **Slack and Discord copy:** Turn on slack or discord under outputs.chat (both off by default) to get ready-to-paste announcement text. Nothing is posted. Mentions like @everyone are defused, so a paste can't ping anyone.
- **Short clips:** Turn on the video settings under outputs to make short vertical or square MP4 clips from release images and screenshots. They are made locally with an ffmpeg you install. The feature is off by default. If ffmpeg is missing, you get a warning and the bundle is still written.

## Checks and voice

- **Flagged sentences:** Every sentence written for a release is now checked against the changes behind it. Sentences with unbacked numbers, claims or quoted names are flagged for you to review. Nothing is blocked or rewritten.
- **Learn your voice:** A new voice profile, set with voice.profile, holds short notes on how you write. Write it by hand or learn it from your past edits. It is added to the model's prompts. Nothing is learned or saved unless you ask.

## Working with coding agents

- **justshipped mcp** starts a local MCP server. A coding agent can check setup, generate a bundle, read and edit its files, redraw images and preview the publish plan. It has no publish tool, so publishing stays your step.
- **justshipped init with --agent-skill** writes a skill into your project that teaches Claude Code and Codex how to run Just Shipped, review first. Existing files block the write unless you add --force.

## Draft-only targets

All of these save drafts. None of them publishes, sends or schedules.

- **Newsletters:** New resend, mailchimp and loops targets save the newsletter text as a draft in each service. They never send, schedule or test-send. They are untested against the live services.
- **Blogs:**
  - hashnode saves a draft on a Hashnode publication. It reads your access token from an environment variable by default. You can set the target to read a different variable instead.
  - wordpress saves a draft through the WordPress REST API, using an Application Password. It leaves a post alone once it is no longer a draft. It is untested against a live site.
  - devto saves an unpublished dev.to article and updates that draft on a re-run. If the article is already published or scheduled, it is left alone with a warning.
  - ghost saves a draft through the Admin API. You publish it, and decide whether to email it to members, in Ghost.
- **Stores:**
  - play puts your Google Play text into the release notes of a draft release on a track. It never creates a release or rolls one out. It handles one language for now, chosen with the language setting.
  - app-store writes your App Store text into the What's New field of the version being prepared. It never submits for review. It handles one locale for now, chosen with the locale setting.

## Studio and render

- Roundups now appear in the studio next to releases, with the same launch kit, refine and share screens. Edits you save are kept the next time you run justshipped roundup.
- In the studio, **Rewrite with these choices** now redraws images as well as text, the same way justshipped generate does. It asks you to confirm first, and your own edits are kept.
- justshipped render now accepts a roundup folder and redraws its images with no AI call. Roundup images can also have a picture behind the words, from the command line and in the studio.
- The bundle branch now carries those pictures, so the preview and ship commands redraw each image with its backdrop. A picture over the size limit is left off with a warning.

## Fixes

- The codex provider no longer loads your global Codex instructions or history into release-writing runs. If Codex has no saved login file, the error now tells you to run codex login.
- The published npm package now keeps its justshipped command, so running it through npx works.
- Publishing no longer refuses files with a false "passes through a symlink" error, which could happen on macOS. Real symlinks are still refused.
- A contributor is now thanked once, not twice under a git name and a forge login.
- The generic and security lines now appear as the last bullets under Fixed in the changelog.

Source and docs: https://github.com/cwaits6/justshipped