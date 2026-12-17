# Just Shipped 0.4.0

This release changes what happens when a model fails, adds monorepo support, and gives you more checks before anything goes public. Here is what matters when you run the tool.

## A model that produces nothing now fails the run

If a configured model gives nothing usable, the run now exits 5 and prints the redacted cause. Before, it exited 0 and wrote commit subjects as public text. Nothing is written on failure, so your bundle stays as it was.

To let rules write the pieces that have no text yet, pass --allow-rules-fallback. You can also turn on the matching setting in the model block of your config.

## One config for every app in a monorepo

An optional list of apps in one config covers several apps. Each app can override its own name and site, its release settings, its bundle folder and its cost limit. The generate and check commands run every app, or only the ones you name with a repeatable --app flag. One failing app does not stop the others.

## Readiness can block a ship

ship --check and publish --check now stop with exit 7 when readiness finds problems. A config setting does the same, with off, errors and warnings as values.

Reviewers can approve pieces with a pull request review or a "/justshipped approve" comment. Both are off by default. The README now says which command to use when.

## A checklist of what still needs a person

The publish and ship commands now say "Shared as drafts" or "Drafts created", with one line per target and its link. They also print a launch checklist and store it in the bundle. With --strict, they exit 7 when anything is left out. A re-run after a partial failure creates only what is missing.

## Cost estimate and a cheaper dry run

With a model, generate --dry-run now stops after sorting and grouping and prints an estimate for the write stages. Pass --dry-run=full for the old full run. Cost and model reported by the Claude and Codex CLIs are recorded and shown. When the cost is unknown, it prints "unknown".

## Keep unchanged pieces, retry only rule fallbacks

A re-run keeps a piece's text when its inputs have not changed. A review setting (keep or rewrite) controls this, and generate --unchanged-pieces overrides it for one run.

generate --retry-fallbacks calls the model only for files that rules wrote. The new rewrite command redoes single pieces, with an optional --instruction.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A note that is only a skip word, such as none, keeps the change out of the public notes. The settings sit in the author note block under rules. The init command can offer a pull request template snippet.

## A read-only launch kit page

The new kit command builds a release bundle into a static, read-only page. It shows every piece as it will go out, its images, the readiness findings and the launch checklist. The GitHub Action gets a launch-kit input that uploads the page as an artifact.

## Kokoro voice-over for clips

A new first-party voice plugin, kokoro, reads item summaries through a Kokoro server you host yourself. Choose it as the voice-over plugin in the video outputs settings. Clips now mix in a voice plugin's audio, and new settings set the text length, the audio format and how audio fits. With no plugin configured, you get one warning and clips without voice-over.

## Alt text, threads, draft links and engagement data

- Images get alt text written by rules. It is on by default, and a setting turns it off.
- Social channels can write threads. They go out as one draft where the service allows it.
- Each scheduler records a link to its draft.
- Loops can report engagement.

## Studio and CLI additions

The studio can start a new release and shows the estimated cost first. In Settings you can add a source or target. The CLI gains change list and change move, plus image list, image design and image words.

## Two new targets: changelog-file and fastlane

Both write files into your working tree.

- changelog-file keeps a rolling changelog in an existing docs site. A re-run replaces that version's entry.
- fastlane writes store text into fastlane folders. It checks store limits before it writes anything.

## Keep shipped bundles on a branch

The outputs.keep setting can keep each shipped bundle on a branch or in a pull request. site --from-releases builds the site from bundle zips on Releases. The site command now fails when it finds no bundles, unless you pass --allow-empty.

## List scheduler channels

Run the channels command with a target name. It uses your configured key to list the channels or accounts it can see, and prints YAML to paste. With --write it adds the ids to your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Doctor catches more CI problems

doctor and check now report when approvals are required, CI runs ship, and approvals are not shared on the branch. In that case CI would send nothing. Workflows written by init now have a manual run trigger, so you can re-run by hand. doctor also checks that the agent CLI model is installed and signed in.

It also warns when a release tool opens its pull request or release with the default GitHub token, so your Just Shipped workflow never starts. The generated workflows no longer cancel release runs. doctor and publish --plan now check target settings the same way.

## Also in this release

**Preview and review**
- With no version given or detected, preview infers one from conventional commits since the last semver tag. Turn this off with --no-infer-version or the infer version setting under release.
- The preview comment's table now nests the changes a pull request covers. Set the review setting for the change table to flat for the old table.
- preview --local writes the comment to a file and posts nothing. ship --plan shows what every target would do without sending anything.
- The new pull command and studio --from-branch fetch a version's bundle branch for local work.
- review request-changes records a change request the same way the studio does. The studio kit can approve every piece that has no open findings.
- A review setting for the feed makes the Site feed follow the changelog, have its own approval, or never be held back. New MCP review tools arrive, and another review setting can make them read-only.

**Output and site**
- The changelog site's index pages get a search box and filters for area, version and month. Turn them off with --no-search or the outputs.site.search setting.
- outputs.images.public can be none, release or site. With release, the Release targets upload images as assets and pass the addresses to later targets. With site, the site command copies the images and targets use your site URL. doctor and check warn when a target needs an image address and none is set.
- The Release targets take a merge layout setting: append (the default), collapse, or a layout that puts public notes first. A credits setting under outputs can drop the credits line when only maintainers are credited.
- The GitHub Release target now uploads a replacement asset before it deletes the old one, so a failed upload keeps the old asset.

**Writing**
- item list and item edit set a title or summary that all pieces use. item edit takes --title, --summary and --clear. The studio gets a Rename button.
- check warns with edited-file-missing-items when a kept, hand-edited file does not mention items in the release. Set the review setting for edited files to append to have new items added without rewording your text. The default stays keep.
- Rules-only drafts drop trailing pull request numbers, fold away junk commits such as wip, and cancel a commit against its revert. generate prints a "Rules-only draft" note when no model was used.
- The claim check no longer flags questions, greetings or calls to action. A sentence keeps its earlier verdict while its text is unchanged. You can remember accepted sentences in an accepted-claims file, and review approve with a piece name records an approval. A strictness setting offers off, standard and strict.

**Studio**
- Settings → Model has a "Diff limits" group for the three diff limit values. When diffs are sent to the model, the writer also gets a short list of changed UI strings, routes and setting names. Settings for visible text under model control this.
- The studio reads the config from disk on each request and shows a notice when the file changed. Each card shows one state. A rewrite is a proposal with old and new text side by side, and nothing is written until you choose Keep. After you turn on a platform in Settings, the kit offers "Write it now" for it.

**CLI**
- generate, preview, ship and roundup print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log with a file name, and --log-prompts. generate --show-prompts prints what would go to the model without calling it.
- init now asks about platforms, scheduler, model and where bundles live. Each question has a flag, and --yes takes the defaults. It adds the forge source for GitHub, GitLab or Gitea/Forgejo origins, and detects claude and codex on your PATH.
- "Cannot tell the version" now names the last tag and prints two commands to copy: generate --to with the last tag, and generate --version with the next one. With no tags, it says so. The docs now say a release tag is not required.

**Fixes**
- A re-run to a Postiz thread draft now sends the whole thread and replaces the later posts. If no usable group is listed, only the opening post is updated, with a warning.
- plugins shows real versions for bundled and separately installed plugins.
- roundup dates releases by tag date. --place-by bundle keeps the old rule.
- voice learn skips when there are too few edits, set by --min-edits or a voice setting.
- The workflow init writes now binds the key variable your config names.
- init no longer writes the sample feature card template unless you pass --template.
- publish --plan reports an invalid target next to the valid plans, and --skip-invalid sends the rest.
- A settings key nested in a target now gets a message saying to move its contents up.
- A new app.description key holds the app description, separate from app.audience.

Full project: https://github.com/cwaits6/justshipped