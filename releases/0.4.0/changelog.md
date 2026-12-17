---
app: Just Shipped
version: 0.4.0
date: 2026-12-17
---

## New

- One config for every app in a monorepo

  An optional list of apps in one config lets you cover several apps. Each app can override its own name and site, its release settings, its bundle folder and its cost limit. generate and check run every app, or only the ones you name with a repeatable --app flag. One failing app does not stop the others.
- Kokoro voice plugin for clip voice-over

  A new first-party voice plugin, kokoro, reads item summaries through a Kokoro server you host yourself. Choose it as the voice-over plugin in the video outputs settings. Clips now mix in a voice plugin's audio, and new settings set the text length, the audio format and how audio fits. With no plugin configured, you get one warning and clips without voice-over.
- Read-only launch kit page

  The new kit command builds a release bundle into a static, read-only page. It shows every piece as it will go out, its images, the readiness findings and the launch checklist. The GitHub Action gets a launch-kit input that uploads the page as an artifact.
- Alt text, threads, draft links and more engagement data

  Images now get alt text written by rules. It is on by default and has a setting to turn it off. Social channels can write threads, which go out as one draft where the service allows it. Each scheduler records a link to its draft, and Loops can report engagement.
- Start releases in the studio and run more from the CLI

  The studio can start a new release, showing the estimated cost first. In Settings you can add a source or target. The CLI gains change list and change move, plus image list, image design and image words.
- Changelog file and fastlane targets

  Two new targets write files into your working tree. changelog-file keeps a rolling changelog in an existing docs site, and a re-run replaces that version's entry. fastlane writes store text into fastlane folders and checks store limits before it writes anything.
- Readiness can block a ship, and approvals work from the pull request

  ship --check and publish --check stop with exit 7 when readiness finds problems. A config setting does the same, with off, errors and warnings as values. Reviewers can approve pieces with a pull request review or a /justshipped approve comment. Both are off by default. The README now says which command to use when.
- Keep unchanged pieces and retry only rule fallbacks

  A re-run keeps a piece's text when its inputs have not changed. A review setting (keep or rewrite) controls this, and generate --unchanged-pieces overrides it for one run. generate --retry-fallbacks calls the model only for files that rules wrote. The new rewrite command redoes single pieces, with an optional --instruction.
- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after sorting and grouping and prints an estimate for the write stages. Pass --dry-run=full for the old full run. Cost and model reported by the Claude and Codex CLIs are recorded and shown. When the cost is unknown, it prints "unknown".
- Use the release note written in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only a skip word, such as none, keeps the change out of the public notes. The settings sit in the author note block under rules. init can offer a pull request template snippet.
- Checklist of what still needs a person

  publish and ship now say "Shared as drafts" or "Drafts created", with one line per target and its link. They also print a launch checklist and store it in the bundle. With --strict, they exit 7 when anything is left out. A re-run after a partial failure creates only what is missing.
- Keep shipped bundles on a branch

  The outputs.keep setting can keep each shipped bundle on a branch or in a pull request. site --from-releases builds the site from bundle zips on Releases. site now fails when it finds no bundles, unless you pass --allow-empty.
- List scheduler channels from the CLI

  The new channels command, run as channels <target>, uses your configured key to list the channels or accounts it can see. It prints YAML to paste. With --write it adds the ids to your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- Preview can work out the next version

  With no version given or detected, preview infers one from conventional commits since the last semver tag. Turn this off with --no-infer-version or the infer version setting under release. The preview comment's table now nests the changes a pull request covers. Set the review setting for the change table to flat for the old table.
- Search and filter on the changelog site

  The changelog site's index pages get a search box and filters for area, version and month. They run in the browser and are on by default. Turn them off with --no-search or the outputs.site.search setting.
- Progress, verbose output and a log file

  generate, preview, ship and roundup print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would go to the model without calling it.
- Request changes from the CLI and approve the Site feed

  review request-changes records a change request the same way the studio does. The studio kit can approve every piece that has no open findings. A review setting for the feed makes the Site feed follow the changelog, have its own approval, or never be held back. New MCP review tools arrive, and another review setting can make them read-only.
- Rehearse preview and ship locally

  preview --local writes the comment to a file and posts nothing. ship --plan shows what every target would do without sending anything. The new pull command and studio --from-branch fetch a version's bundle branch for local work. A missing git remote now gets one plain message.
- Rename an item once for every piece

  item list and item edit set a title or summary that all pieces use. item edit takes --title, --summary and --clear. The studio gets a Rename button. A review setting for item renames chooses whether affected files are rewritten or only marked.
- Public addresses for release images

  The outputs.images.public setting can be none, release or site. With release, the Release targets upload images as assets and pass the addresses to later targets. With site, the site command copies the images and targets use your site URL. doctor and check warn when a target needs an image address and none is set.
- Warning when an edited file misses new changes

  check now warns with edited-file-missing-items when a kept, hand-edited file does not mention items in the release. Set the review setting for edited files to append to have new items added without rewording your text. The default stays keep.

## Improved

- Diff limits in studio Settings and visible text for the writer

  Settings → Model now has a "Diff limits" group for the three diff limit values. When diffs are sent to the model, the writer also gets a short list of changed UI strings, routes and setting names. Settings for visible text under model control this.
- Studio picks up config edits and previews rewrites

  The studio now reads the config from disk on each request and shows a notice when the file changed. Each card shows one state. A rewrite is a proposal with old and new text side by side, and nothing is written until you choose Keep. After you turn on a platform in Settings, the kit offers "Write it now" for it.
- Cleaner merged Release body and safer asset replacement

  The Release targets take a merge layout setting: append (the default), collapse, or a layout that puts public notes first. A credits setting under outputs can drop the credits line when only maintainers are credited. The GitHub Release target now uploads a replacement asset before it deletes the old one, so a failed upload keeps the old asset.
- Init asks what to set up

  init now asks about platforms, scheduler, model and where bundles live. Each question has a flag, and --yes takes the defaults. It adds the forge source for GitHub, GitLab or Gitea/Forgejo origins. It also detects claude and codex on your PATH.
- Cleaner rules-only notes

  Rules-only drafts drop trailing pull request numbers from item text. Junk commits such as wip are folded away. A commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- Doctor catches silent CI and target set-up problems

  doctor warns when a release tool opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. The generated workflows no longer cancel release runs. doctor and publish --plan now check target settings the same way.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: generate --to with the last tag, and generate --version with the next one. With no tags, it says so. The docs now say a release tag is not required.

## Fixed

- Run fails when the model produces nothing

  If a configured model gives nothing usable, the run now exits 5 and prints the redacted cause. It no longer exits 0 and writes commit subjects as public text. Nothing is written, so the bundle stays as it was. To let rules write the pieces that have no text yet, pass --allow-rules-fallback or turn on the matching setting in the model block of your config.
- Doctor flags unshared approvals and a model CLI that is not ready

  doctor and check now report when approvals are required, CI runs ship, and approvals are not shared on the branch. In that case CI would send nothing. Workflows written by init now have a manual run trigger, so you can re-run by hand. doctor also checks that the agent CLI model is installed and signed in.
- Postiz thread re-runs rewrite later posts

  A re-run to a Postiz thread draft now sends the whole thread and replaces the later posts instead of leaving them beside new ones. If no usable group is listed, only the opening post is updated, with a warning.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action. A sentence keeps its earlier verdict while its text is unchanged. You can remember accepted sentences in an accepted-claims file, and review approve <piece> records an approval. A strictness setting offers off, standard and strict.
- Real plugin versions and several small fixes

  plugins shows real versions for bundled and separately installed plugins. roundup dates releases by tag date, and --place-by bundle keeps the old rule. voice learn skips when there are too few edits, set by --min-edits or a voice setting. The workflow init writes now binds the key variable your config names.
- Tidier init output and clearer target errors

  init no longer writes the sample feature card template unless you pass --template. publish --plan reports an invalid target next to the valid plans, and --skip-invalid sends the rest. A settings key nested in a target now gets a message saying to move its contents up. A new app.description key holds the app description, separate from app.audience.
