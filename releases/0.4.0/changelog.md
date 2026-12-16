---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Launch kit page from a release bundle

  New justshipped kit [bundle] command builds a static, read-only page from a release bundle. It shows every piece, its images, the readiness findings and the launch checklist. The GitHub Action gets a launch-kit input (off by default) that uploads the page as an artifact.
- Alt text, threads, draft links and more engagement data

  Images now get alt text written by rules, and each scheduler target sends it where the service has a field. Social channels can send a thread, set with outputs.social.threads. Schedulers record a link to each draft, and Loops can now report engagement.
- Start releases and add targets in the studio

  The studio can now start a new release and add a source or target from Settings. The CLI gets justshipped change list|move and justshipped image list|design|words, which record the same edits the studio does.
- Inferred version for preview and a nested change table

  The preview command with no version works out the next one from conventional commits since the last semver tag. Turn that off with --no-infer-version or the matching release setting. The preview table now nests the commits and tickets a pull request covers, and a review setting keeps the old flat table.
- Readiness gate, approval from the pull request, and command guidance

  ship --check and publish --check can block a ship on readiness findings and exit 7. Reviewers can approve pieces from a pull request review or a /justshipped approve comment, both off by default. The README now says which command to use when.
- Request changes from the CLI and approve the whole kit

  justshipped review request-changes records a change request from the CLI. The studio kit can approve all pieces with no open findings, and MCP gets review tools. The Site feed can now be approved, and a review setting picks whether it follows the changelog, has its own approval, or is never held back.
- Rehearse preview and ship, open a preview in the studio

  preview --local writes the comment to a file without pushing or posting. ship --plan shows what each target would do. justshipped pull <version> and justshipped studio --from-branch <version> fetch a preview's bundle and open it. A missing git remote now gets one plain message.
- Use the release note written in the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now the starting text for that change. A section that holds only a skip word such as none keeps the change out of the public notes. Configure it in the rules block for author notes.
- Checklist of what still needs a person after drafts

  publish and ship now print "Shared as drafts" or "Drafts created", one line per target with its link. They also print and store a launch checklist covering drafts, copy-only pieces and held-back pieces. --strict exits 7 when anything is left out. GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.
- Keep shipped bundles or build the site from Releases

  New outputs.keep setting (none, branch or pr) keeps each shipped bundle on a branch or in a pull request. site --from-releases builds the site from bundle zips on Releases. The site command now fails with no bundles unless you pass --allow-empty.
- List scheduler channels with your key

  justshipped channels <target> uses the key your scheduler target names to list its channels, then prints the YAML to paste. --write puts the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully and only reads.
- Diff limits in Settings and visible text hints

  Settings → Model now has a "Diff limits" group for the per-file, per-change and per-run limits. When diffs are sent, the writer also gets a short list of changed UI strings, routes and setting names. Two model settings turn that list on or off and cap its length per change.
- Rolling changelog file and fastlane store text

  Two new targets write files into your working tree. changelog-file keeps a rolling changelog in a docs site, in md or mdx format. fastlane writes store release notes for deliver and supply, and fails if any text is over a store limit.
- Search and filter on the changelog site

  The changelog site's index pages get a search box and area, version and month filters. They run in the browser and are on by default. Turn them off with outputs.site.search.enabled or --no-search.
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands print a line per stage on standard error. New flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts prints what would be sent to the model.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and where bundles live, or takes flags or --yes. It adds a forge source for GitHub, GitLab and Gitea/Forgejo origins. It also finds claude and codex on your PATH and writes the matching model block.
- Renamed items carry into every piece

  Rename an item once and every piece uses the new name. Use justshipped item list and justshipped item edit <item> [--title] [--summary] [--clear], or Rename in the studio. A review setting chooses whether other files are rewritten or only marked.
- Public addresses for release images

  New outputs.images.public setting (none, release or site) gives images a public address. With release, images upload as assets of the Release. With site, they are copied into the changelog site. The doctor and check commands warn when a target needs an address and none is set.
- Left-out and unsure lists in the preview

  The preview comment, studio review screen and bundle now list changes left out of the public notes, with reasons, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  Later runs report which items a hand-edited file does not mention. The check command adds an edited-file-missing-items warning. A review setting can switch to append mode, which adds new items to the file without rewording your text.

## Improved

- Keep unchanged pieces, retry fallbacks, rewrite one piece

  Re-runs now keep pieces whose inputs did not change; a review setting or generate --unchanged-pieces changes that. generate --retry-fallbacks calls the model only for files written by rules. New justshipped rewrite <piece>... [--instruction] rewrites single pieces, and text slightly over a limit is trimmed by rule.
- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after classify and group and prints an estimate for the write stages. --dry-run=full keeps the old full run. Costs reported by the Claude and Codex CLIs are recorded and shown, and a failed run shows "unknown" instead of $0.00.
- Cleaner merged Release body and safer asset uploads

  Release targets get a merge layout choice: keep appending, collapse the release tool's notes, or put public notes first. A credits setting can drop the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until its replacement uploads.

## Fixed

- Fail the run when the model produces nothing

  A configured model that produces nothing now fails the run with exit 5 and prints the redacted cause. Your bundle is left untouched. Pass --allow-rules-fallback, or turn on the matching model setting, to fall back to rules. The check command reports a new written-without-model finding.
- Studio reads config live and previews rewrites

  The studio now reads the config from disk on every request and shows a notice when the file changes. It offers "Write it now" for platforms with no piece, shows one state per card, and shows a rewrite side by side to Keep or Discard.
- Fewer false alarms from the claim check

  The claim check now knows your app facts and no longer flags questions, greetings or calls to action. Verdicts stay stable across runs. You can remember accepted sentences with justshipped review approve <piece> or in the studio, and set claim strictness to off, standard or strict.
- Doctor flags approvals that can't reach CI

  The doctor and check commands now flag the case where approvals are required, a CI workflow ships, and approvals are not shared on the branch. Workflows written by init gain a manual-run trigger. doctor also checks that your agent CLI model is installed and signed in.
- Cleaner rules-only notes

  Rules-only notes no longer show trailing pull request numbers like (#N). Junk commits such as wip are folded, and a commit and its revert cancel out. The generate command labels the output "Rules-only draft".
- Doctor catches silent CI and target problems

  The doctor command warns when a release tool opens its pull request with the default workflow token, so your Just Shipped workflow never starts. Preview runs no longer double up on a pull request update. doctor and publish --plan now check target settings the same way.
- Clearer error when the version is unknown

  "Cannot tell the version" now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. The docs now say a release tag is not required.
- Real plugin versions and small setup and voice fixes

  The plugins command shows real versions, and roundup places releases by tag date. voice learn waits for enough edits, set by a new voice setting or --min-edits. The workflow init writes binds the key variable your config names. Typing "voice learn" as one word now suggests the spaced form.
- Tidier init and clearer target config errors

  The init command no longer writes a sample feature-card template unless you pass --template. publish --plan reports an invalid target inline, and --skip-invalid sends the valid ones. A nested settings: key now gets a message telling you to move it, and the new app.description key holds your app's description.
