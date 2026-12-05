---
app: Just Shipped
version: 0.1.1
date: 2026-12-05
---

## New

- Visual template editor in the studio

  You can now change an image template's layout, text and look in the studio, with no code. Duplicate a built-in layout in Settings → Templates, edit it on a live preview, and save it to your repo. Four starters ship: Card, Poster, Minimal and Summary.
- Static changelog site and What's new widget

  The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. You can host the result anywhere static, like GitHub Pages. It also ships a What's new widget you can embed in your app.
- Outputs per language

  Every output is now written for each language listed under outputs.languages, not just the first. The first language keeps the plain paths. Other languages go in a folder named for their language tag. Translations get the same checks as the first language.
- Local MCP server for coding agents

  justshipped mcp starts a local MCP server over stdin and stdout. Agents like Claude Code, Codex or Cursor can check setup, generate a bundle, read and edit its files, redraw images, preview a publish and start the studio. There is no publish tool, so publishing stays a human step.
- Error and crash impact for fixes

  A new Sentry source reads Sentry issues named in your changes. Notes can then say how many people an error reached, like "fixed a crash that hit about 1,200 people". Only counts are read. If the token is missing or Sentry fails, you get a warning and the run goes on.
- Feature usage to rank items

  Map app features to analytics events in the rules.features setting, and items that touch much-used features rank higher. A new PostHog source reads aggregate event counts. The usage numbers are recorded in the release bundle.
- Render command and picture backdrops for roundups

  justshipped render now accepts a roundup folder and redraws its images from their sidecars, with no AI call. Roundup images can also get a picture backdrop, from the CLI and in the studio. Edited sidecars are kept.
- Newsletter drafts in Resend, Loops and Mailchimp

  Three new targets, Resend, Loops and Mailchimp, save your newsletter snippet as a draft. You send it from the service. They never send or schedule. They were tested only against recorded payloads, not the live services.
- Resolve tickets from Jira, Shortcut and GitHub Issues

  Ticket references in your changes now resolve through new Jira and Shortcut sources, and through GitHub Issues. Each looks up only the tickets your changes name. If the same project key is set for both Linear and Jira, you get a warning and it resolves in neither.
- Post drafts on Hashnode

  A new Hashnode target saves your blog post as a draft on a Hashnode publication. You publish it on Hashnode. On a re-run it updates the draft. If the draft was scheduled, submitted or published, it warns and leaves it alone.
- Blog post drafts in WordPress

  A new WordPress target saves your blog post as a draft post through the REST API. You publish it in WordPress. It was built from the API docs and recorded payloads only, so it is untested on a live site.
- Article drafts on dev.to

  A new dev.to target saves your blog post as an unpublished dev.to article. Re-runs update that draft. If the article was published or scheduled, it warns and leaves it alone. You publish on dev.to.
- Show roundups in the studio

  Roundups now appear in the studio next to releases. They open on the same launch kit, refine and share screens. You can edit them, regenerate them, redraw images, and plan or publish. Your edits are kept the next time you run justshipped roundup.
- Blog post drafts in Ghost

  A new Ghost target saves your blog post as a draft through the Ghost Admin API. You publish it, and decide on emailing members, in Ghost. If the post was already published or scheduled, it warns and leaves it alone.
- Versions for each audience

  You can now write the same release for other readers. Turn on the versions setting under outputs to get a support memo or developer notes. Both are off by default. The support memo lives in an internal folder, and internal files never go to public targets.
- Flag sentences no change supports

  Every sentence written for a release is now checked against the changes it came from. Sentences no change backs are flagged for you to review. Nothing is blocked or rewritten. An optional model check is skipped when you pass --no-ai.
- Short clips from release images and screenshots

  Release bundles can now include short MP4 clips, vertical or square, made locally with your own ffmpeg. Turn them on with the outputs.video setting. They are off by default. No AI video model and no network are used.
- Monthly and quarterly roundups

  justshipped roundup combines several releases into one kit. Pick a range with --month, --quarter, or --from and --to. It writes a post, social posts, an email and images into a roundups folder inside your bundle directory. It starts from the reviewed bundles, and your edits are kept.
- Learn the owner's voice from their edits

  A voice profile is a short Markdown file of notes on how you write, set with the voice.profile setting. When a model writes, it reads the profile. You can write it by hand or learn it from edits you made to past notes. Nothing is learned or saved unless you ask.
- Set What's New on the editable App Store version

  A new App Store target writes your App Store text into App Store Connect as the What's New text of an unsubmitted version. You submit for review yourself. It handles one locale, set by the locale setting.
- Slack and Discord announcement copy

  Turn on the outputs.chat setting to get ready-to-paste Slack and Discord announcements. Mentions like @everyone are neutralized. Nothing is posted, because there is no target for these.
- Set release notes on a Google Play draft release

  A new Play target puts your Google Play text into Play Console as the release notes of a draft release on a track. You roll it out yourself. It never creates a release or changes its status. It handles one language, set by the language setting.
- Agent skill for Claude Code and Codex

  A ready-made skill teaches coding agents to run Just Shipped review-first. justshipped init --agent-skill writes it into your project for Claude Code and Codex. It won't replace existing files unless you pass --force.

## Improved

- Regenerate all now remakes images too

  In the studio, **Rewrite with these choices** now redraws the kit's images along with the text, like justshipped generate does. It first asks you to confirm. Edited image words are kept, and existing backdrop pictures are reused.

## Fixed

- Thank each person once, fixed lines under Fixed

  Contributors are no longer thanked twice under their git name and forge login. The generic and security lines now appear as the last bullets under the Fixed heading in the changelog.
- Bug fixes and performance improvements.
