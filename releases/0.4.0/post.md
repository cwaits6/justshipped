# Just Shipped 0.4.0: stricter gates, safer re-runs, and a clearer view of what ships

This release changes what happens when a model fails and lets you stop a bad ship before it goes out. It also makes re-runs cheaper and gives you more ways to correct a draft.

## A silent model failure now fails the run

If a configured model produces nothing usable, the run now exits 5 and prints the redacted cause. It used to exit 0. Nothing is written, so an existing bundle stays as it was.

If you want the old fallback to rules, pass --allow-rules-fallback, or turn on the matching option under the model settings. Check your CI for jobs that relied on exit 0.

## Readiness gate and approving from the pull request

Run ship --check or publish --check. You can also set the readiness config option to errors or warnings. A ship with findings then stops before anything is sent and exits 7. The default is off.

You can now approve pieces from the pull request. Either an approving review or a /justshipped approve comment works. Two new review settings turn this on. Both are off by default, and the author needs write access.

The README now says which command to use when.

## Keep unchanged pieces, rewrite one piece

A re-run now keeps any piece whose inputs haven't changed.

- A new review setting for unchanged pieces switches back to rewriting everything. The generate flag --unchanged-pieces does the same for one run.
- generate --retry-fallbacks calls the model only for pieces that rules wrote.
- The new justshipped rewrite command redoes a single piece. Add --instruction to say what to change.

## Use the release note from the pull request

A "Release note" or "Release notes" section in a pull or merge request body is now used as the author's note for that change. If the note is only none, internal, n/a or skip, the change stays out of the public notes.

Tune this in the new author note block in the rules settings. init can also offer a pull request template snippet.

## Rename an item once for every piece

Rename an item once and every piece uses the new title and summary. On the CLI, use item list and item edit, with --title, --summary or --clear. In the studio, use Rename. A new review setting for item renames picks rewrite or mark.

## init asks what to set up

When you run init in a terminal, it now asks four questions: platforms, scheduler, model and bundle choice. Each has a flag, and --yes takes the defaults.

It also adds a forge source for GitHub, GitLab and recognisable Gitea/Forgejo origins. Both init and doctor look for claude and codex on your PATH.

## Cost estimate and a cheaper dry run

With a model, generate --dry-run now stops after classify and group. It prints an estimate for the write stages instead of running them. Use --dry-run=full, or the matching model setting, for the old full run.

Cost and model reported by the Claude and Codex CLIs are now recorded and shown. A failed run prints "unknown" rather than "$0.00".

## A launch checklist for what still needs a person

publish and ship now print "Shared as drafts" or "Drafts created", with one line per target. They also print a launch checklist, which is stored in the bundle too.

--strict exits 7 when anything is left out. A re-run after a partial failure creates only what is missing. The GitHub and Gitea release targets get an opt-in setting to create a draft Release when none exists.

## Also new

- **Progress and logs.** generate, preview, ship and roundup print one line per stage on standard error, with a spinner only in a terminal. New global flags are --verbose, --quiet, --no-progress, --log <file> and --log-prompts. generate --show-prompts shows what would go to the model without calling it. Secrets are redacted.
- **Review from the CLI.** justshipped review request-changes records a change request on one or more pieces. The studio kit can approve every piece with no open findings. MCP gets review tools, and review.mcp sets whether they have full access or can only read. A new setting for the Site feed's approval takes changelog, own or none.
- **Rehearse and preview.** preview --local writes the comment to a file and posts nothing. ship --plan shows what each target would do without sending. justshipped pull <version> fetches the bundle branch. justshipped studio --from-branch <version> fetches it and opens the studio. ship now checks all target settings before it pushes the bundle branch. A missing git remote gets one plain message.
- **Public addresses for images.** The new outputs.images.public setting takes none, release or site. With release, the Release targets upload images as assets and pass the addresses to later targets. With site, justshipped site copies them. doctor and check warn when a target needs an image address and nothing provides one.
- **Left out and unsure.** The preview comment, studio review screen and bundle now list changes that were left out, with a reason, and entries that are close calls. check adds an unsure-entries warning that never blocks.
- **Edited files.** check warns with edited-file-missing-items when a file you edited doesn't mention items added later. A new review setting for edited files can be keep (the default) or append. Append adds the new items without rewording your text.
- **Keep shipped bundles.** outputs.keep (none, branch or pr) saves each shipped bundle to a branch or opens a pull request for it. That way roundup, voice learn, engagement and site can still find it. site --from-releases builds from bundle zips on Releases. site with no bundles now fails unless you pass --allow-empty. init can write a Pages workflow example.
- **Scheduler channels.** The new channels command, run with a target, lists the channels or accounts your scheduler key can see and prints the YAML to paste. Add --write to put the ids in your config. It works for Buffer, Mixpost, Postiz, Publer and Typefully.
- **Merged Release body.** The GitHub, Gitea and GitLab Release targets have a new layout choice: append (the default), collapse the release tool's notes into a collapsed block, or put the public notes first. The release is no longer described twice. With outputs.credits set to skip (the default), the credits line is dropped when every author is an owner or maintainer. The GitHub target now keeps the old asset until its replacement uploads.

## Fixes and smaller changes

- **Claim check.** It no longer flags questions, greetings or calls to action, and it gives the same verdict across runs. Accept a sentence with the review approve command or the studio's "remember this for later releases". A new claim strictness setting offers standard, off and strict.
- **CI problems.** doctor warns when a release tool opens its pull request with the default token GitHub Actions provides, so your preview or ship workflow never starts. doctor and check flag the case where the require approval setting is on, the share on branch setting is off and CI ships. Workflows that init writes now include a manual run trigger. The example workflows cancel only superseded pull request runs, never a release run. doctor also checks that your agent CLI model is installed and signed in.
- **Targets.** doctor and publish --plan now check targets the same way, with plain messages. publish --plan reports an invalid target inline.
- **Rules-only notes.** Items no longer end with the pull request number in brackets. Junk commits such as wip are folded away, and a commit and its revert cancel out. generate prints a "Rules-only draft" note when no model was used.
- **init.** It no longer writes the feature card template file unless you pass --template. A nested settings: key now gets a message saying to move it. The new app.description key holds the app description, separate from app.audience.
- **Plugins, roundup and voice.** plugins now shows real plugin versions. roundup places releases by tag date, and --place-by bundle keeps the old rule. voice learn waits for enough edits (five by default, set with --min-edits or a voice setting). Typing "voice learn" as one word now suggests the spaced form. The workflow init writes binds the key variable your config names.
- **Unknown version.** The "Cannot tell the version" error now names the last tag and prints two commands to copy: justshipped generate --to <last tag> and justshipped generate --version <next>. With no tags, it says so and gives a command that works without them. The exit code is still 4.

Full project and source: https://github.com/cwaits6/justshipped