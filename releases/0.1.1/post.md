# Just Shipped 0.1.1

This release adds many new outputs and targets. One release bundle can now reach chat, newsletters, blogs, app stores, a changelog site and coding agents. Most of it stays off until you turn it on in your config.

## New outputs and targets

**Roundups get render and picture backdrops.** The render command now accepts a roundup folder and redraws its images from their sidecars, with no AI call. Roundup images can have a picture behind the words, from the command line and in the studio. Roundups also show in the studio next to releases. A new roundup command builds a monthly, quarterly or date-range roundup from your reviewed releases.

**Slack and Discord announcement copy.** Turn on the Slack or Discord switch under the chat outputs in your config. You get a ready-to-paste announcement file for each in the bundle. It is copy only, and nothing is posted. Mentions that would ping a whole channel are defused, and your edits are kept.

**Newsletter drafts in Resend, Loops and Mailchimp.** The new Resend, Mailchimp and Loops targets save the bundle's newsletter snippet as a draft. You send it from the service. These targets never send, schedule or test-send. They have not been tested against the live services.

**Tickets from Jira, Shortcut and GitHub Issues.** These are new ticket sources that sit beside Linear. They look up only the tickets named in your collected changes and add each one as a linked change. If two trackers claim the same key, you get a warning and that key is skipped.

**Static changelog site and What's new widget.** The new site command builds a static changelog site from every release bundle, with a feed and a list of recent releases. You can set the output folder, the site URL, the base path and the config file, and ask for JSON output. The site includes a small What's new widget you can embed in your app. It only shows public content.

**Outputs for each audience.** Turn on the per-audience outputs in your config to get a support memo and developer notes. Developer notes list breaking changes first, each with a reference. Files meant for your team never go to public targets. Security and embargoed changes stay out of both.

**Flag sentences no change supports.** Claim checks now compare each sentence in your first-language outputs with the changes it came from. Unsupported numbers, claim words and quoted names are flagged for review. Nothing is blocked or rewritten.

**Short clips from release images and screenshots.** Turn on the short-clip outputs in your config to make short vertical or square MP4 clips locally with your own ffmpeg. Clips are built from title, item and outro frames plus your screenshots. This is off by default. It uses no AI video model and no network.

**Outputs per language.** Every language you list in the language setting for outputs now gets its own set of outputs. The first language keeps the plain paths. The others go under a folder named for the language tag. Translations come from the first language's final text, with the same checks, and your edits are kept.

**Agent skill and local MCP server.** Running init with its agent-skill option writes a skill for Claude Code and Codex into your project. The new mcp command starts a local MCP server. An agent can use it to generate a bundle, edit its files, redraw images and preview publishing. The agent has no publish tool.

**Learn your voice from your edits.** A voice profile file, chosen in your config, now feeds the model's prompts. You can write it by hand or learn it from the edits you made to past notes. Nothing is learned or saved unless you ask.

**Blog post drafts in Hashnode, WordPress, dev.to and Ghost.** These new targets save your blog post as a draft. You publish it on the site yourself. On a re-run they update the draft. They leave a post alone if it was already published.

**Store text for Google Play and the App Store.** These new targets set your store text on a draft. The Google Play target sets release notes on a draft release. The App Store target sets What's New on the editable version. They never submit or roll out. They handle one language for now.

## Improvements

- **Regenerate all now remakes images too.** In the studio, **Rewrite with these choices** now redraws the kit's images along with the text, as the generate command does. It asks for confirmation first. It mentions possible cost when an image model is set. Your edits are kept.
- **Picture backdrops travel on the bundle branch.** The bundle branch now carries your backdrop pictures, so preview and ship redraw images with their backdrops. Pictures over 8 MiB, or past 32 MiB per bundle, are left off with a warning.

## Fixes

- **Your global Codex instructions no longer leak into runs.** The Codex provider now runs in a private temporary Codex home. Your own global instructions file is not loaded into release writing. Only your login file is linked, and the temporary folder is removed after each run.
- **The command survives npm publish.** The published package now keeps its command, so running it straight from npm works. npm 11 had been dropping it from the package.
- **Credit each person once.** Contributors are no longer thanked twice under a git name and a forge login.
- **Fixed lines stay under Fixed.** The generic and security lines now appear as the last bullets in the Fixed section of the changelog, instead of loose sentences.

Bug fixes and performance improvements.

Full project: https://github.com/cwaits6/justshipped