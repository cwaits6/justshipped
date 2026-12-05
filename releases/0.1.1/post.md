# Just Shipped 0.1.1

This release adds a template editor, a changelog site, per-language outputs and a local MCP server. It also adds many new places to send drafts. Publishing stays a human step in every case.

## Biggest changes

**Visual template editor in the studio.** Change an image template's layout, text and look with no code. In Settings → Templates, duplicate a built-in layout, edit it on a live preview, and save it to your repo. Four starters ship: Card, Poster, Minimal and Summary.

**Static changelog site and What's new widget.** The new justshipped site command builds a static changelog site from your release bundles. It takes the options --out, --url, --base-path, --config and --json. Host the result anywhere static, like GitHub Pages. A What's new widget you can embed in your app comes with it.

**Outputs per language.** Every output is now written for each language listed under the outputs.languages setting, not just the first. The first language keeps the plain paths. Other languages go in a folder named for their language tag. Translations get the same checks as the first language.

**Local MCP server for coding agents.** The justshipped mcp command starts a local MCP server over stdin and stdout. Agents like Claude Code, Codex or Cursor can check setup, generate a bundle, read and edit its files, redraw images, preview a publish and start the studio. There is no publish tool.

## Better notes from your data

- **Error and crash impact.** A new Sentry source reads Sentry issues named in your changes. Notes can say how many people an error reached, like "fixed a crash that hit about 1,200 people". Only counts are read. If the token is missing or Sentry fails, you get a warning and the run goes on.
- **Feature usage ranking.** In the rules.features setting, map app features to analytics events. Items that touch much-used features then rank higher. A new PostHog source reads aggregate event counts. The numbers are recorded in the release bundle.
- **Ticket lookup.** Ticket references now resolve through new Jira and Shortcut sources, and through GitHub Issues. Each looks up only the tickets your changes name. If the same project key is set for both Linear and Jira, you get a warning and it resolves in neither.
- **Unsupported sentences flagged.** Every sentence is checked against the changes it came from. Sentences no change backs are flagged for review. Nothing is blocked or rewritten. An optional model check is skipped when you pass --no-ai.
- **Voice profile.** Point the voice.profile setting at a short Markdown file of notes on how you write. A model reads it when it writes. Write it by hand or learn it from your edits to past notes. Nothing is learned or saved unless you ask.

## Roundups

- **justshipped roundup** combines several releases into one kit. Pick a range with --month, --quarter, or --from and --to. It writes a post, social posts, an email and images into a roundups folder inside your bundle directory. It starts from the reviewed bundles, and your edits are kept.
- **Roundups in the studio.** They appear next to releases and open on the same launch kit, refine and share screens. Edit, regenerate, redraw images, and plan or publish. Your edits are kept the next time you run justshipped roundup.
- **justshipped render for roundups.** It now accepts a roundup folder and redraws its images from their sidecars, with no AI call. Roundup images can also get a picture backdrop, from the CLI and in the studio. Edited sidecars are kept.

## New draft targets

All of these save a draft. You publish or send from the service.

- **Hashnode:** saves your blog post as a draft on a publication. Re-runs update the draft. If it was scheduled, submitted or published, it warns and leaves it alone.
- **WordPress:** saves a draft post through the REST API. Built from the API docs and recorded payloads only, so it is untested on a live site.
- **dev.to:** saves an unpublished article. Re-runs update the draft. If the article was published or scheduled, it warns and leaves it alone.
- **Ghost:** saves a draft through the Ghost Admin API. You publish, and decide on emailing members, in Ghost. If the post was already published or scheduled, it warns and leaves it alone.
- **Resend, Loops and Mailchimp:** save your newsletter snippet as a draft. They never send or schedule. Tested only against recorded payloads, not the live services.
- **App Store:** writes your App Store text into App Store Connect as the What's New text of an unsubmitted version. You submit for review yourself. It handles one locale, set by the locale setting.
- **Play:** puts your Google Play text into Play Console as the release notes of a draft release on a track. You roll it out yourself. It never creates a release or changes its status. It handles one language, set by the language setting.

## More outputs

- **Versions for each audience.** Turn on the versions setting under outputs to get a support memo or developer notes. Both are off by default. The support memo lives in an internal folder, and internal files never go to public targets.
- **Short clips.** Release bundles can include short MP4 clips, vertical or square, made locally with your own ffmpeg. Turn them on with the outputs.video setting. They are off by default. No AI video model and no network are used.
- **Slack and Discord copy.** Turn on the outputs.chat setting for ready-to-paste announcements. Mentions like @everyone are neutralized. Nothing is posted, because there is no target for these.

## Smaller changes

- **Agent skill.** Run justshipped init --agent-skill to write a ready-made skill into your project for Claude Code and Codex. It teaches agents to run Just Shipped review-first. It won't replace existing files unless you pass --force.
- **Regenerate all remakes images.** In the studio, **Rewrite with these choices** now redraws the kit's images along with the text, like the justshipped generate command does. It asks you to confirm first. Edited image words are kept, and existing backdrop pictures are reused.
- **Fixed:** contributors are no longer thanked twice under their git name and forge login. The generic and security lines now appear as the last bullets under the Fixed heading in the changelog.

Source and docs: https://github.com/cwaits6/justshipped