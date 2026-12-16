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
- Progress, verbose output and a log file

  The generate, preview, ship and roundup commands now print one line per stage on standard error, with a spinner when standard error is a terminal. New global flags --verbose, --quiet, --no-progress, --log and --log-prompts help you debug a run, and an environment variable can also name the log file. generate --show-prompts prints what would be sent to the model without calling it. Output is redacted, and standard output gains no extra lines.
- Cost estimate before a run, lighter dry run

  With a model, a dry run from generate (--dry-run) now stops after classify and group, prints the table and an estimate of tokens and cost for the write stages, and skips the model calls for them. Pass --dry-run=full, or set the matching model setting to full, to keep the old full run. Cost and model reported by the Claude and Codex CLIs are now recorded and shown as "as reported by the CLI", and an optional setting can refuse a run whose estimate is over a set amount.
- Use the release note from the pull request

  A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune it in a new author note block in the rules settings; init can also offer a pull request template snippet.}
- Launch checklist after drafts are created

  The publish and ship commands now print "Shared as drafts" / "Drafts created" instead of "Published", with one line per target and a launch checklist of what still needs a person. The checklist is stored in the bundle, and --no-checklist turns it off. With --strict (or the publish.strict setting), the command exits 7 when anything is left out. The check command has a new finding, pieces-not-approved, for unapproved pieces, and a re-run after a partial failure creates only what is missing.
- Keep shipped bundles on a branch or build the site from releases

  The new outputs.keep setting can save each shipped bundle to a separate orphan branch or to a pull request, and never writes to the default branch. The site command accepts --from-releases to build from bundle zips on Releases, and it now fails with a plain message when it finds no bundles unless you pass --allow-empty. The init command can also write a Pages workflow example.
- Request changes from the CLI and approve a whole kit

  justshipped review request-changes records a change request on one or more pieces, and the studio kit can approve every piece that has no open findings. MCP gets review tools, and review.mcp sets whether they have full access or can only read. A new setting for the Site feed's approval takes changelog, own or none.
- Rehearse preview and ship, open a preview in the studio

  preview --local writes the comment to a file and posts nothing, and ship --plan shows what every target would do without sending. justshipped pull <version> fetches the bundle branch, and justshipped studio --from-branch <version> fetches it and opens the studio. ship now checks all target settings before it pushes the bundle branch, and a missing git remote gets one plain message.
- Rename an item once, in every piece

  The new item list and item edit commands (run as justshipped item list and justshipped item edit, with --title, --summary and --clear) let you set an item's title or summary once, and every output uses it. The studio has a Rename button beside Why? and Move. A new review setting, with a matching flag and the values rewrite or mark, controls how files that still use the old title are handled.
- Public addresses for release images

  The new outputs.images.public setting (none, release or site) says where release images get a public address. With release, the Release targets upload the images as assets and pass the addresses to later targets. With site, justshipped site copies them. doctor and check warn when a target needs an image address and nothing provides one.
- See what was left out and what is unsure

  The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. The check command adds an unsure-entries warning that never blocks.
- Warn when an edited file misses new changes

  The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append, which adds the new items without rewording your text.}
- List scheduler channels from the CLI

  The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Improved

- init asks what to set up

  When you run init in a terminal, it now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults. It also adds a forge source for GitHub, GitLab and recognisable Gitea/Forgejo origins, and init and doctor look for claude and codex on your PATH.
- Cleaner merged Release body and safer asset uploads

  The GitHub, Gitea and GitLab Release targets have a new layout choice for the merged body: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. So the release is no longer described twice. With the outputs.credits setting on skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.

## Fixed

- A silent model failure now fails the run

  When a configured model produces nothing usable, the run now exits 5 and prints the redacted cause instead of exiting 0. Nothing is written, so an existing bundle stays as it was. Pass --allow-rules-fallback, or turn on the matching option under model, to fall back to rules.}
- Studio reads config changes, one state per card, and rewrite preview

  The studio now reads the config from disk on each request, shows a notice when the file changed, and returns a 409 if the file is unreadable or invalid. After you save Settings, it offers "Write it now" for any platform that is on but has no piece. Each card shows one state, and a rewrite shows old and new text side by side so you can Keep or Discard it. The studio.rewrite setting chooses between propose and write.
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

  The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate with --to set to the last tag, and justshipped generate with --version set to the next version. With no tags, it says so and gives the command that works without them. The exit code is unchanged, and the docs now state that a release tag is not required.
