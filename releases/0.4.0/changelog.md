---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Keep unchanged pieces and rewrite one piece

  A re-run now keeps any piece whose inputs haven't changed. A new review setting for unchanged pieces, or the generate flag --unchanged-pieces for one run, switches that back to rewriting. The generate --retry-fallbacks flag calls the model only for pieces that rules wrote. The new justshipped rewrite command redoes a single piece, with an optional --instruction.}
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new merge layout setting with three choices: append, collapse and public first. This stops the merged body from repeating itself. A new credits setting can drop the credits line when every author is an owner or maintainer, and the GitHub Release target keeps the old asset until its replacement has uploaded.}
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error. New global flags are --verbose, --quiet, --no-progress, --log (with a file) and --log-prompts. The flag --show-prompts on generate prints what would be sent to the model without calling it.
- init asks what to set up

  The init command now asks about platforms, scheduler, model and where bundles live, then writes your answers. Each question has a flag, and --yes takes the defaults. It also adds your forge source and looks for claude or codex on your PATH.
- Request changes and approve a whole kit

  The new review request-changes command records a change request from the CLI. The studio kit gets "Approve all that have no open findings", and MCP gets review tools. A new review setting for feed approval lets the Site feed be approved on its own.}
- Rehearse preview and ship locally

  Run preview with --local to write the comment body to a file without pushing or posting. Run ship with --plan to see what each target would do and send nothing. The new pull command and the --from-branch option on studio fetch a bundle branch and open it in the studio.
- Cost estimate and cheaper dry runs

  With a model, generate --dry-run now stops after classify and group and prints a cost estimate for the write stages. Pass --dry-run=full, or set the dry run option under model to full, for the old full run. Claude and Codex cost and model are now recorded and shown "as reported by the CLI".}
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Rename an item once for every piece

  Rename an item once and every piece uses the new title and summary. Use item list and item edit (with --title, --summary or --clear) on the CLI, or Rename in the studio. A new review setting for item renames picks rewrite or mark.}
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. Targets such as Buffer, which only take images by address, can then use them. The doctor and check commands warn when a target needs an address and nothing provides one.
- Launch checklist after drafts are created

  The publish and ship commands now say "Shared as drafts" or "Drafts created" and print a launch checklist of what still needs a person. It is stored in the bundle, and ship posts it as a comment. The --strict flag exits 7 when anything is left out, and --no-checklist turns the checklist off for one run.
- Keep shipped bundles on a branch

  The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request. The roundup, voice learn, engagement and site commands can read bundles from there. The site command also takes --from-releases to build from Release zips, and with no bundles it now fails unless you pass --allow-empty.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Real plugin versions and smaller setup and voice fixes

  The plugins command now shows real plugin versions. The roundup command places releases by tag date, and --place-by bundle keeps the old rule. The voice learn command waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form, and the workflow init writes binds the key variable your config names.}
- Tidier init and clearer target errors

  The init command no longer writes the feature card template file unless you pass --template. The publish --plan command shows each target's plan and reports an invalid one inline. A nested settings: key now gets a message saying to move it. The new app.description key holds the app description, separate from app.audience.
- Fewer false alarms from the claim check

  The claim check no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- Flag approvals that can't reach CI and a model CLI that isn't ready

  The doctor and check commands now flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger so you can re-run by hand. The doctor command also checks that your agent CLI model is installed and signed in.}
- Cleaner rules-only notes

  Rules-only notes no longer end items with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert now cancel out. The generate command prints a "Rules-only draft" note when no model was used.}
- doctor catches silent CI and target problems

  The doctor command now warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. The example workflows cancel only superseded pull request runs, never a release run. The doctor and publish --plan commands now check targets the same way, with plain messages.}
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names your last tag and prints two commands to copy: generate with --to and that tag, and generate with --version and the next version. With no tags, it gives a command that works without them. The docs now say a release tag is not required.
