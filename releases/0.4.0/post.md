# Just Shipped 0.4.0

This release makes runs safer to trust and easier to rehearse. It also adds a launch kit page, new targets, and a lot of polish. Here is what changes when you run the tool.

## Check these first

- **A model that produces nothing now fails the run.** It exits with 5 and prints the redacted cause. Your bundle is left untouched. To fall back to rules, pass --allow-rules-fallback or turn on the matching model setting. The check command reports a new written-without-model finding.
- **The site command fails when there are no bundles.** Pass --allow-empty to allow it.
- **A dry run with a model is cheaper.** generate --dry-run now stops after classify and group, then prints an estimate for the write stages. Use --dry-run=full for the old full run. Costs reported by the Claude and Codex CLIs are recorded and shown. A failed run shows "unknown" instead of $0.00.
- **Re-runs keep pieces whose inputs did not change.** A review setting or generate --unchanged-pieces changes that.

## What's new

**Launch kit page.** justshipped kit [bundle] builds a static, read-only page from a release bundle. It shows every piece, its images, the readiness findings and the launch checklist. The GitHub Action has a launch-kit input, off by default, that uploads the page as an artifact.

**Rehearse before you ship.**
- preview --local writes the comment to a file without pushing or posting.
- ship --plan shows what each target would do.
- justshipped pull <version> and justshipped studio --from-branch <version> fetch a preview's bundle and open it.
- A missing git remote now gets one plain message.

**Preview works out the version.** The preview command with no version infers the next one from conventional commits since the last semver tag. Turn that off with --no-infer-version or the matching release setting. The preview table now nests the commits and tickets a pull request covers. A review setting keeps the old flat table.

**Gate ships on readiness.** ship --check and publish --check can block a ship on readiness findings and exit 7. Reviewers can approve pieces from a pull request review or a /justshipped approve comment. Both are off by default. The README now says which command to use when.

**Know what still needs a person.** The publish and ship commands print "Shared as drafts" or "Drafts created", one line per target with its link. They also print and store a launch checklist covering drafts, copy-only pieces and held-back pieces. --strict exits 7 when anything is left out. GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.

**Use the note written in the pull request.** A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A section holding only a skip word such as none keeps the change out of the public notes. Configure it in the rules block for author notes.

**Review from the CLI and studio.**
- justshipped review request-changes records a change request from the CLI.
- The studio kit can approve all pieces with no open findings.
- MCP gets review tools.
- The Site feed can now be approved. A review setting picks whether it follows the changelog, has its own approval, or is never held back.

**More from the studio and CLI.** The studio can start a new release and add a source or target from Settings. The CLI gets justshipped change list|move and justshipped image list|design|words, which record the same edits the studio does.

**Social and schedulers.**
- Images get alt text written by rules, and each scheduler target sends it where the service has a field.
- Social channels can send a thread, set with outputs.social.threads.
- Schedulers record a link to each draft.
- Loops can now report engagement.
- justshipped channels <target> lists a scheduler's channels with your key and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and only reads.

**Keep bundles, build from Releases.** The new outputs.keep setting (none, branch or pr) keeps each shipped bundle on a branch or in a pull request. site --from-releases builds the site from bundle zips on Releases.

**Rewrite and retry.**
- generate --retry-fallbacks calls the model only for files written by rules.
- justshipped rewrite <piece>... [--instruction] rewrites single pieces.
- Text slightly over a limit is trimmed by rule.

## New targets and site features

- **changelog-file** keeps a rolling changelog in a docs site, in md or mdx format.
- **fastlane** writes store release notes for deliver and supply. It fails if any text is over a store limit.
- **Search and filters** on the changelog site's index pages: a search box plus area, version and month filters. They run in the browser and are on by default. Turn them off with outputs.site.search.enabled or --no-search.
- **Public addresses for images.** The new outputs.images.public setting (none, release or site) gives images a public address. With release, images upload as assets of the Release. With site, they are copied into the changelog site. The doctor and check commands warn when a target needs an address and none is set.

## Better visibility

- The generate, preview, ship and roundup commands print a line per stage on standard error. New flags: --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model.
- The preview comment, studio review screen and bundle list changes left out of the public notes, with reasons, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Later runs report which items a hand-edited file does not mention. The check command adds an edited-file-missing-items warning. A review setting can switch to append mode, which adds new items without rewording your text.
- Settings → Model has a "Diff limits" group for the per-file, per-change and per-run limits. When diffs are sent, the writer also gets a short list of changed UI strings, routes and setting names. Two model settings turn that list on or off and cap its length per change.

## Setup and editing

- The init command now asks about platforms, scheduler, model and where bundles live, or takes flags or --yes. It adds a forge source for GitHub, GitLab and Gitea/Forgejo origins. It finds claude and codex on your PATH and writes the matching model block. It no longer writes a sample feature-card template unless you pass --template.
- Rename an item once and every piece uses the new name. Use justshipped item list and justshipped item edit <item> [--title] [--summary] [--clear], or Rename in the studio. A review setting chooses whether other files are rewritten or only marked.
- Release targets get a merge layout choice: keep appending, collapse the release tool's notes, or put public notes first. A credits setting can drop the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until its replacement uploads.

## Fixes

- **Fewer false claim-check alarms.** The claim check knows your app facts and no longer flags questions, greetings or calls to action. Verdicts stay stable across runs. Remember accepted sentences with justshipped review approve <piece> or in the studio. Set claim strictness to off, standard or strict.
- **The doctor command catches silent CI problems.**
  - It warns when a release tool opens its pull request with the default workflow token, so your Just Shipped workflow never starts.
  - doctor and check flag the case where approvals are required, a CI workflow ships, and approvals are not shared on the branch.
  - doctor checks that your agent CLI model is installed and signed in.
  - Preview runs no longer double up on a pull request update.
  - doctor and publish --plan check target settings the same way.
  - Workflows written by init gain a manual-run trigger, and bind the key variable your config names.
- **Studio is more current.** It reads the config from disk on every request and shows a notice when the file changes. It offers "Write it now" for platforms with no piece, shows one state per card, and shows a rewrite side by side to Keep or Discard.
- **Cleaner rules-only notes.** No trailing pull request numbers like (#N). Junk commits such as wip are folded, and a commit and its revert cancel out. The generate command labels the output "Rules-only draft".
- **Clearer unknown-version error.** "Cannot tell the version" now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. The docs now say a release tag is not required.
- **Smaller fixes.**
  - The plugins command shows real versions, and roundup places releases by tag date.
  - voice learn waits for enough edits, set by a new voice setting or --min-edits. Typing "voice learn" as one word now suggests the spaced form.
  - publish --plan reports an invalid target inline, and --skip-invalid sends the valid ones.
  - A nested settings: key now gets a message telling you to move it.
  - The new app.description key holds your app's description.

Full source and issues: https://github.com/cwaits6/justshipped