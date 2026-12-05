# Just Shipped 0.1.1

This release adds a lot. You can now ship to more places, write for more audiences, and check the copy more closely. Most new targets save drafts only. You stay in charge of publishing.

## Outputs per language

Every language in the **outputs.languages** setting now gets its own full set of outputs, not just the first. The first language keeps the plain paths. Each other language goes in a folder named for its language tag, such as the tag for French. Translated text goes through the same checks as the first language.

## Roundups across releases

The new **justshipped roundup** command combines several releases into one post, social posts, an email and images. Pick a month, a quarter, or a start and end date. It reads your reviewed bundles, edits included, and keeps hidden changes out.

Roundups also show up in the studio next to releases. You can open, edit, regenerate, render and plan publishing on the same screens. Targets that only work for releases show as unavailable for a roundup.

## A changelog site and a What's new widget

The new **justshipped site** command builds a static changelog site from your release bundles. Host it anywhere, such as GitHub Pages. It also includes a "What's new" widget you can embed in your app. Options let you set the output folder, the site URL, a base path, a config file, and JSON output.

## Claim checks on written sentences

Claim checks now compare each written sentence with the changes behind it. Sentences with unbacked numbers, claim words or quoted names are flagged for review. Nothing is blocked or rewritten. An optional model check runs unless you turn it off with the option that skips AI.

## Ticket sources: Jira, Shortcut and GitHub Issues

New Jira, Shortcut and GitHub Issues sources look up the tickets named in your changes and add them as linked changes. If two trackers claim the same ticket key, the run warns and skips that key for both.

## Versions for each audience

Turn on a support memo or developer notes under the **outputs.versions** setting to get them for the same release. Both are off by default. Files meant for your team stay out of public targets.

## Voice profile

A voice profile file, set with the **voice.profile** setting, holds notes on how you write. It is added to the model's prompts. You can write it by hand or learn it from your past edits. Nothing is learned or saved unless you ask.

## A local MCP server for coding agents

The new **justshipped mcp** command starts a local MCP server over stdin and stdout. Coding agents can check setup, generate, read and edit bundle files, render images and preview publishing. There is no publish tool, so publishing stays your step.

A new agent skill also teaches Claude Code and Codex to run Just Shipped review-first. The new **--agent-skill** option on the init command writes it into your project. It does not overwrite existing files unless you pass **--force**.

## Chat announcement copy

Turn on Slack or Discord under the **outputs.chat** setting to get a ready-to-paste announcement in the chat folder of the bundle. Nothing is posted for you. Mass mentions are defused, and your own edits are kept when you regenerate.

## Short video clips

With **outputs.video** enabled, the tool makes short vertical and square MP4 clips from release frames and screenshots. It uses ffmpeg, which you install yourself. It is off by default, and a missing ffmpeg only gives a warning.

## Newsletter drafts

New Resend, Mailchimp and Loops targets save the newsletter snippet as a draft. You send it from the service. These targets never send, schedule or test-send. They were built from the public API docs and have not been tried against the live services.

## Blog post drafts

Each of these targets saves your blog post as a draft. You publish it on the platform.

- **Hashnode:** saves a draft on your Hashnode publication. It never publishes or schedules, and on a re-run it updates its own draft.
- **WordPress:** saves a draft through the WordPress REST API. It leaves posts alone once they are no longer drafts. It was not tested against a live site.
- **dev.to:** saves an unpublished article and updates it on re-runs. If the article was already published, it leaves it alone and warns.
- **Ghost:** saves a draft through the Ghost Admin API. You publish it, and choose whether to email members, in Ghost. A post that is no longer a draft is left alone with a warning.

## App store release notes

- **Google Play:** the new play target puts your Google Play store text into the release notes of a draft release on a track in Google Play Console. You roll it out yourself. It never creates a release and handles one language for now.
- **App Store:** the new app-store target writes your App Store text as the What's New text of an editable App Store version. You submit for review yourself. It handles one locale for now, chosen with the locale setting.

## Studio and bundle improvements

- **Picture backdrops:** the bundle branch now carries the pictures behind the words, so preview and ship redraw images with them. Pictures over the size caps are left off with a warning, and those images are drawn without the picture.
- **Rewrite with these choices:** in the studio, this now redraws images as well as text, the way generate does. It asks you to confirm first and warns about cost if an image model is set. Your edits are kept.

## Fixes

- The Codex provider no longer picks up your personal global AGENTS.md from your Codex home when writing release notes. Each run uses a private temporary Codex home. If you have no saved login file, the error now tells you to run codex login.
- Contributors are now thanked once, not twice under a git name and a forge login. The generic and security lines now appear as the last bullets in the Fixed section of the changelog.
- The published npm package now keeps its command, so running it through npx works. Before, npm 11 dropped it on publish.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped