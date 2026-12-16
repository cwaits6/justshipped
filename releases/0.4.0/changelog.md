---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error while the model works, with a spinner when standard error is a terminal. New global flags --verbose, --quiet, --no-progress, --log and --log-prompts help you debug, and generate --show-prompts prints what would be sent to the model without calling it.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and bundle choice, and writes your answers. Each question has a flag, and --yes takes the defaults. It also adds the forge source for a GitHub, GitLab or Gitea/Forgejo origin, and looks for claude and codex on your PATH.
- Request changes and approve whole kits from the CLI

  The new review request-changes command records a change request from the command line. In the studio, one step approves every piece in a kit that has no open findings. The MCP server gains review tools, and a new review setting lets the Site feed follow the changelog, be approved on its own, or never be held back.
- Rehearse preview and ship locally

  preview --local writes the comment to a file without pushing or posting, and ship --plan shows what each target would do without sending anything. The new pull command fetches a bundle branch into your local bundle folder, and studio --from-branch does that and opens the studio. A missing git remote now gets one plain message.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change, on GitHub, GitLab and Gitea/Forgejo. A note that is only a skip word, such as none, keeps the change out of the public notes. A new block of author-note settings under rules lets you change the headings, skip words and length cap.
- Rename an item once for every piece

  The new item list and item edit commands let you set an item's title or summary once, and every piece uses it. The studio also gets a Rename button on "What's in this release". A new review setting for item renames controls whether pieces are rewritten or only marked.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) gives release images a public address. Release targets can upload them as assets of the Release, or the site command can host them, so tools like Buffer can use them. doctor and check warn when a target needs an address and none is set.
- A checklist of what still needs a person

  The publish and ship commands now report "Shared as drafts" with one line per target. They also print and store a launch checklist of drafts, copy-only pieces, held-back pieces and open warnings. --strict exits 7 when anything is left out, and a re-run after a partial failure creates only what is missing.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited does not mention items added since. A new review setting for edited files can be set to append, which adds new items without rewording your text. The default, keep, leaves the file as it is.
- Keep shipped bundles on a branch

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle on a branch or in a pull request. The roundup, voice learn, engagement and site commands can read them. site --from-releases builds from Release zips, and site with no bundles now fails unless you pass --allow-empty.
- List scheduler channels from the CLI

  The new channels command lists the channels or accounts your scheduler key can see and prints the YAML to paste. With --write it adds the ids to your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully, and it only reads.
- See what was left out and what is unsure

  The preview comment and the studio review screen now list the changes left out of the public notes, with reasons, and the entries that are close calls. The check command adds an unsure-entries warning that never blocks.

## Improved

- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after the classify and group stages and prints a token and cost estimate instead of running the full write. Use --dry-run=full to keep the old behavior. Cost and model reported by the Claude Code and Codex CLIs are now recorded and shown, and a failed run prints "unknown" rather than "$0.00".
- Cleaner merged Release body and safer asset uploads

  The Release targets have a new merge layout option, so the release is no longer described twice: keep today's append layout, collapse the release tool's notes, or put the public notes first. A new credits setting under outputs drops the credits line when only maintainers are credited. The GitHub Release target now keeps the old asset until its replacement uploads.
- Tidier init output and clearer target errors

  The init command no longer writes a feature card template unless you ask with --template. publish --plan reports an invalid target inline beside the valid plans, and the opt-in --skip-invalid skips bad targets on a real run. The new app.description key holds your app's description, apart from app.audience.
- Cleaner rules-only notes

  Rules-only drafts no longer show trailing pull request numbers, and they fold junk subjects like "wip". A commit and its revert now cancel out. The generate command labels its output "Rules-only draft" when no model was used.
- Clearer error when the version is unknown

  "Cannot tell the version" now names your last tag and prints two commands to copy: generate with --to for the last release, and generate with --version for unreleased work. The docs now say a release tag is not required.

## Fixed

- Runs fail when a configured model produces nothing

  If a configured model gives nothing usable, the run now exits 5 and prints the redacted cause instead of silently writing commit subjects. Pass --allow-rules-fallback to write only the missing pieces by rules. After the first timeout, no more model calls are made.
- Plugin versions, roundup dates and setup fixes

  The plugins command shows real versions, and typing "voice learn" as one word now suggests the spaced form. The roundup command places releases by tag date, and a new roundup setting keeps the old rule. Running voice learn with too few edits now stops early, and a new voice setting sets that limit. The workflow that init writes now binds the key variable your config names.
- Fewer false alarms from the claim check

  The claim check now ignores questions, greetings and calls to action, and keeps a sentence's verdict stable between runs. You can remember accepted sentences in an accepted-claims file, approve a piece with the review approve command, and pick a strictness of standard, off or strict.
- Catch unshared approvals and a model CLI that isn't ready

  The doctor and check commands now flag the case where approvals are required but not shared on the branch while CI ships. Workflows from init gain a manual-run trigger so you can re-run by hand. doctor also checks that the agent CLI model is installed and signed in.
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default GitHub token, so your preview or ship workflow never starts. The generated workflows no longer cancel release runs. doctor and publish --plan now check targets the same way.
