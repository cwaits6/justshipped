---
app: Just Shipped
version: 0.4.0
date: 2026-12-19
---

## New

- Keep shipped bundles on a branch, or build the site from releases

  New setting outputs.keep (none, branch or pr) saves each shipped bundle to a branch or a pull request. That way site, roundup, voice learn and engagement can still find it. site --from-releases builds the site from bundle zips on Releases. site with no bundles now fails unless you pass --allow-empty.
- Handle every app in a monorepo from one config

  An optional apps: list lets one config cover several apps, each with its own overrides. generate and check run every app, or only the ones you name with --app <id>. Other commands refuse and tell you to use --config per app.
- Voice plugin for a self-hosted Kokoro server

  A new first-party voice plugin, kokoro, reads clip voice-over from a Kokoro-FastAPI server that you run yourself. Pick kokoro as the video voice-over plugin in your config. Nothing is bundled or downloaded, and the cost line reads about $0.00.
- Mix a voice plugin's voice-over into clips

  With video voice-over turned on and a voice plugin set, each item's summary is read aloud and mixed into its part of the clip. New settings cap the text length, pick mp3 or wav, and choose whether audio is cut or lengthened to fit. Audio is cached in the bundle, so a second run of the same release makes no call. --dry-run shows the voice-over cost.
- Build a read-only launch kit page from a release bundle

  New justshipped kit [bundle] command turns a bundle into a static page. It shows every piece as it will go out, plus images, readiness findings and the launch checklist. The GitHub Action gets a launch-kit input that uploads the page as an artifact.
- Alt text, threads, draft links and more engagement sources

  Images now get alt text, and each scheduler sends it where the service has a field for it. The outputs.social.threads setting lets a channel post a thread. Schedulers record a link to each draft, and engagement can now be read from Loops.
- Start a release and add targets in the studio, edit changes and images from the CLI

  The studio has a New release button and can add a source or target in Settings. New justshipped change list|move and justshipped image list|design|words commands do from the CLI what the studio does. Studio Settings also cover languages, team notes, the review gate and plain video values.
- Rolling changelog file and fastlane store text

  Two new targets write files into your working tree and send nothing over the network. changelog-file keeps a rolling changelog in a docs site. fastlane writes store release notes into fastlane folders and fails if a text is over a store limit.
- Readiness can block a ship, and approvals work from the pull request

  ship --check and publish --check can stop a ship on readiness findings and exit 7. An approving review or a /justshipped approve <piece> comment can now approve pieces. The README now says which command to use when.
- Keep unchanged pieces, retry fallbacks, rewrite one piece

  A re-run now keeps the text of pieces whose inputs did not change. A review setting controls this, and generate --unchanged-pieces overrides it for one run. generate --retry-fallbacks calls the model only for pieces written by rules. New justshipped rewrite <piece>... rewrites a single piece.
- Estimate cost before a run

  With a model, generate --dry-run now stops after classify and group, and prints a cost estimate for the write stages. Use --dry-run=full to get the old full run. Claude and Codex runs record the cost and model the CLI reports, and print "unknown" when none was reported.
- Use the release note an author wrote in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the starting text for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. A new block of settings under rules controls the headings and skip words.
- List what still needs a person after drafts are created

  publish and ship now print "Shared as drafts" or "Drafts created", with a link per target, and store a launch checklist. --strict exits 7 if anything was left out. Scheduler targets that fail partway now create only what is missing on a re-run. GitHub and Gitea release targets can create a draft Release if you turn on a new opt-in setting.
- List scheduler channels with the configured key

  New justshipped channels <target> lists the channels or accounts your key can see and prints the YAML to paste. --write puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- Filter What's new by role

  WhatsNew.mount(el, { role }) now sorts items for that role first, and with only it leaves out the rest. Roles come from the roles you list on each app area in your config. whats-new.json now uses schema version 3.
- Infer the next version for a preview and nest covered changes

  preview with no version can now work out the next one from conventional commits. Turn this off with the matching release setting or --no-infer-version. The preview comment table now nests the changes a pull request covers under it. A review setting set to flat keeps the old table.
- Search and filter the changelog site

  The changelog site's index pages get a search box and area, version and month filters. They run in the browser and are on by default. Turn them off with outputs.site.search or --no-search.
- Show progress, verbose output and a log file

  generate, preview, ship and roundup print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model without calling it.
- Request changes from the CLI and approve a whole kit

  New justshipped review request-changes <piece>... command. The studio kit can approve all pieces that have no open findings. MCP gets review tools, and review.mcp can make it read-only. A review setting now chooses how the Site feed is approved.
- Rehearse preview and ship locally

  preview --local writes the comment to a file and posts nothing. ship --plan shows what each target would do without sending. justshipped pull <version> and studio --from-branch <version> fetch a bundle branch locally. A missing git remote now gets one plain message.
- Carry a renamed item into every piece

  New justshipped item list and justshipped item edit <item> rename an item once for every piece. The studio has a Rename button too. A review setting chooses whether renamed text is rewritten or only marked.
- Public addresses for release images

  New setting outputs.images.public (none, release or site) gives images a public address for targets that need one. release uploads them as assets of the Release, and site copies them into the changelog site. doctor and check warn when a target needs an address and none is set.
- Show what was left out and what is unsure

  The preview comment, the studio review screen and the bundle now list changes left out of the public notes, and entries that are close calls. check gets an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  check and the preview comment now warn with edited-file-missing-items when a hand-edited file does not mention new items. Set the review setting for edited files to append to have new items added without rewording your text. The default, keep, leaves the file as is.

## Improved

- Flag approvals that cannot reach CI and a model CLI that is not ready

  doctor and check now warn when approvals are required but not shared on the branch, since CI would send nothing. Workflows written by init gain a manual-run trigger so you can re-run by hand. doctor also checks that your agent CLI is installed and signed in.
- Edit diff limits in studio Settings and point the writer at visible text

  Settings → Model has a "Diff limits" group for the per-file, per-change and per-run limits. When sending diffs is on, changed UI strings, routes and setting names are passed to the writer as a short visible-text list. A model setting turns the list off or sets its size.
- Cleaner merged Release body, and safer asset re-uploads

  Release targets get a merge layout setting: append, collapse or public-first. A credits setting can drop the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until the replacement uploads.
- init asks what to set up

  init now asks about platforms, scheduler, model and where bundles live, or takes flags or --yes. It adds a forge source for GitHub, GitLab and recognisable Gitea/Forgejo remotes. It also detects claude and codex on PATH. Without a terminal and without --yes, it stops.
- Cleaner rules-only notes

  Rules-only drafts no longer end items with a trailing pull request number. Very short junk subjects such as wip are folded away. A commit and its revert now cancel out. generate labels the output as a rules-only draft.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: generate --to <last tag> and generate --version <next>. With no tags, it says so. The docs now say a release tag is not required.

## Fixed

- Fail the run when a configured model produces nothing

  A configured model that produces nothing now fails the run with exit 5 and prints the cause, instead of exiting 0 with commit subjects. Use --allow-rules-fallback, or the matching model setting, to allow rules-written text. check gets a written-without-model finding.
- Studio reads config at once and previews rewrites

  The studio now reads the config fresh on each request and shows a notice when the file changed. Each card shows one state. A rewrite is shown as a proposal with old and new text, and nothing is saved until you choose Keep. After you turn on a platform, the kit offers "Write it now" for its missing piece.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings and calls to action, and it gives stable results across runs. An accepted-claims file remembers sentences you approved. New review approve <piece> command, and a claim strictness setting of standard, off or strict.
- doctor catches silent CI and target problems

  doctor warns when a release tool opens its pull request or release with the default GitHub token, so your workflow never starts. Preview workflows now cancel older runs only for pull requests. doctor and publish --plan check targets the same way.
- Rewrite a thread draft's later posts on a re-run

  A re-run to a Postiz thread draft now replaces the later posts instead of leaving the old ones. If Postiz gives no usable group, only the opening post is updated and a shorter warning is shown.
- Real plugin versions, roundup dates and smaller setup fixes

  plugins shows real versions. roundup places releases by tag date; --place-by bundle keeps the old rule. voice learn stops when there are too few edits, with a new setting and --min-edits to tune it. The workflow init writes now binds the key variable your config names.
- Tidier init and clearer target errors

  init no longer writes the feature card template unless you pass --template. publish --plan reports an invalid target inline, and --skip-invalid can skip it. A nested settings: key now gets a clear message. New app.description key holds the app description, apart from app.audience.
