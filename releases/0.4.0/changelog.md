---
app: Just Shipped
version: 0.4.0
date: 2026-12-16
---

## New

- Readiness gate, approve from the pull request, clearer command guide

  Run ship --check or publish --check, or set the readiness config option to errors or warnings, and a ship with findings now stops before anything is sent and exits 7. The default is off. An approving review, or a /justshipped approve comment, on the pull request can now approve pieces. Two new review settings turn this on, both are off by default, and the author needs write access. The README now says which command to use when.
- Keep unchanged pieces and rewrite one piece

  A re-run now keeps any piece whose inputs haven't changed. A new review setting for unchanged pieces, or the generate flag --unchanged-pieces for one run, switches that back to rewriting. The generate --retry-fallbacks flag calls the model only for pieces that rules wrote. The new justshipped rewrite command redoes a single piece, with an optional --instruction.}
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Rename an item once for every piece

  Rename an item once and every piece uses the new title and summary. Use item list and item edit (with --title, --summary or --clear) on the CLI, or Rename in the studio. A new review setting for item renames picks rewrite or mark.}
- Progress, verbose output and a log file

  generate, preview, ship and roundup now print one line per stage on standard error, with a spinner only in a terminal. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts shows what would be sent to the model without calling it. Secrets are redacted from all of it.
- Request changes from the CLI and approve a whole kit

  justshipped review request-changes records a change request on one or more pieces, and the studio kit can approve every piece that has no open findings. MCP gets review tools, and review.mcp sets whether they have full access or can only read. A new setting for the Site feed's approval takes changelog, own or none.
- Rehearse preview and ship, open a preview in the studio

  preview --local writes the comment to a file and posts nothing, and ship --plan shows what every target would do without sending. justshipped pull <version> fetches the bundle branch, and justshipped studio --from-branch <version> fetches it and opens the studio. ship now checks all target settings before it pushes the bundle branch, and a missing git remote gets one plain message.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses to later targets. With site, justshipped site copies them. doctor and check warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- Keep shipped bundles or build the site from releases

  outputs.keep (none, branch or pr) saves each shipped bundle to a branch or opens a pull request for it, so roundup, voice learn, engagement and site can still find it. site --from-releases builds from bundle zips on Releases, and site with no bundles now fails unless you pass --allow-empty. init can write a Pages workflow example.
- List scheduler channels from the CLI

  The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Improved

- init asks what to set up

  When you run init in a terminal, it now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults. It also adds a forge source for GitHub, GitLab and recognisable Gitea/Forgejo origins, and init and doctor look for claude and codex on your PATH.
- Cost estimate and a cheaper dry run

  With a model, generate --dry-run now stops after classify and group and prints an estimate for the write stages instead of running them. Use --dry-run=full, or the matching model setting, for the old full run. Cost and model reported by the Claude and Codex CLIs are now recorded and shown, and a failed run prints "unknown" rather than "$0.00".
- Launch checklist for what still needs a person

  publish and ship now print "Shared as drafts" or "Drafts created", one line per target, and a launch checklist that is also stored in the bundle. --strict exits 7 when anything is left out, and a re-run after a partial failure creates only what is missing. The GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.
- Clearer error when the version is unknown

  The "Cannot tell the version" error now names the last tag and prints two commands you can copy: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags, it says so and gives a command that works without them. The exit code is still 4.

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
