# Just Shipped 0.4.0

This release makes re-runs cheaper, runs easier to follow, and failures harder to miss. It also lets you rehearse a ship before anything goes out. The biggest changes come first.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits with code 5 and prints the redacted cause. Before, it exited with code 0 and looked fine. Nothing is written, so an existing bundle stays as it was. To get the old fallback to rules, pass --allow-rules-fallback or turn on the matching option under model in your config.

## Keep unchanged pieces, rewrite one piece

A re-run now keeps any piece whose inputs haven't changed.

- A new review setting for unchanged pieces switches back to rewriting. For a single run, use the generate flag --unchanged-pieces.
- The generate flag --retry-fallbacks calls the model only for pieces that rules wrote.
- The new justshipped rewrite command redoes a single piece. Add --instruction to steer it.

## Cost estimate and cheaper dry runs

With a model, generate --dry-run now stops after the classify and group stages. It prints a cost estimate for the write stages. Pass --dry-run=full, or set the dry run option under model to full, to get the old full run. Claude and Codex cost and model are now recorded and shown "as reported by the CLI".

## Progress, verbose output and a log file

The generate, preview, ship and roundup commands now print one line per stage on standard error. New global flags:

- --verbose, --quiet and --no-progress
- --log (with a file) and --log-prompts

The flag --show-prompts on generate prints what would be sent to the model without calling it.

## Rehearse preview and ship locally

- Run preview with --local to write the comment body to a file. It pushes and posts nothing.
- Run ship with --plan to see what each target would do. It sends nothing.
- The new pull command and the --from-branch option on studio fetch a bundle branch and open it in the studio.

## Launch checklist after drafts are created

The publish and ship commands now say "Shared as drafts" or "Drafts created". They then print a launch checklist of what still needs a person. The checklist is stored in the bundle, and ship posts it as a comment. The --strict flag exits with code 7 when anything is left out. The --no-checklist flag turns the checklist off for one run.

## init asks what to set up

The init command now asks about platforms, scheduler, model and where bundles live, then writes your answers. Each question has a flag, and --yes takes the defaults. It also adds your forge source and looks for claude or codex on your PATH.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. A note that is only none, internal, n/a or skip keeps the change out of the public notes. Tune this in the new author note block in the rules settings. The init command can also offer a pull request template snippet.

## Cleaner merged Release body and safer asset uploads

The GitHub, Gitea and GitLab Release targets have a new merge layout setting with three choices: append, collapse and public first. It stops the merged body from repeating itself. A new credits setting can drop the credits line when every author is an owner or maintainer. The GitHub Release target now keeps the old asset until its replacement has uploaded.

## Keep shipped bundles on a branch

The new outputs.keep setting (none, branch or pr) saves each shipped bundle to a branch or a pull request. The roundup, voice learn, engagement and site commands can read bundles from there. The site command also takes --from-releases to build from Release zips. With no bundles, site now fails unless you pass --allow-empty.

## Public addresses for release images

The new outputs.images.public setting (none, release or site) says where release images get a public address. Targets such as Buffer, which only take images by address, can then use them. The doctor and check commands warn when a target needs an address and nothing provides one.

## Request changes and approve a whole kit

- The new review request-changes command records a change request from the CLI.
- The studio kit gets "Approve all that have no open findings".
- MCP gets review tools.
- A new review setting for feed approval lets the Site feed be approved on its own.

## Rename an item once for every piece

Rename an item once and every piece uses the new title and summary. On the CLI, use item list and item edit (with --title, --summary or --clear). In the studio, use Rename. A new review setting for item renames picks rewrite or mark.

## See what was left out and what is unsure

The preview comment, the studio review screen and the bundle now list changes that were left out, with a reason. They also list entries that are close calls. The check command adds an unsure-entries warning that never blocks.

## Warn when an edited file misses new changes

The check command now warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append. Append adds the new items without rewording your text.

## List scheduler channels from the CLI

The new channels command, run with a target, lists the channels or accounts your scheduler key can see. It prints the YAML to paste. Add --write to put the ids into your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.

## Fixes

**CI and setup checks**
- The doctor command warns when a release tool opens its pull request with the default token GitHub Actions provides. In that case your preview or ship workflow never starts.
- The example workflows cancel only superseded pull request runs, never a release run.
- The doctor command and publish --plan now check targets the same way, with plain messages.
- The doctor and check commands flag the case where the require approval setting is on, the share on branch setting is off and CI ships.
- Workflows that init writes now include a manual run trigger.
- The doctor command also checks that your agent CLI model is installed and signed in.

**Claim check**
- It no longer flags questions, greetings or calls to action, and it gives the same verdict across runs.
- Accept a sentence with review approve or the studio's "remember this for later releases".
- A new claim strictness setting offers standard, off and strict.

**Rules-only notes**
- Items no longer end with the pull request number in brackets.
- Junk commits such as wip are folded away, and a commit and its revert cancel out.
- The generate command prints a "Rules-only draft" note when no model was used.

**init and config errors**
- The init command no longer writes the feature card template file unless you pass --template.
- The publish --plan command shows each target's plan and reports an invalid one inline.
- A nested settings: key now gets a message saying to move it.
- The new app.description key holds the app description, separate from app.audience.

**Plugins, roundups and voice**
- The plugins command now shows real plugin versions.
- The roundup command places releases by tag date. Use --place-by bundle to keep the old rule.
- The voice learn command waits for enough edits: five by default, set with --min-edits or a voice setting.
- Typing "voice learn" as one word now suggests the spaced form.
- The workflow that init writes now binds the key variable your config names.

**Unknown version**
- The "Cannot tell the version" error now names your last tag. It prints two commands to copy: generate with --to and that tag, and generate with --version and the next version.
- With no tags, it gives a command that works without them.
- The docs now say a release tag is not required.

Full project: https://github.com/cwaits6/justshipped