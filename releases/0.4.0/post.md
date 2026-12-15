# Just Shipped 0.4.0: see what was left out, and fewer silent surprises

This release makes the tool say more about what it did and what it skipped. You see what was left out of your notes. You see when a hand-edited file has gone stale. A model that produces nothing now stops the run instead of failing quietly.

## See what was left out and what is unsure

The preview comment, the studio review screen and the bundle now show two short lists:

- **Left out** lists each change that missed the public notes, with a one-line reason.
- **Unsure** lists each close call, with why.

The check command also warns about unsure entries and gives a count. This warning never blocks a run, even in strict mode.

## Launch checklist after drafts are created

The publish and ship commands no longer say "Published". They print "Shared as drafts" or "Drafts created". You get one line per target with its link, then a launch checklist of what still needs a person.

- Pass --no-checklist to skip the checklist.
- With --strict, the run exits 7 when anything is left out.
- After a partial failure, a re-run creates only what is missing.

## Warn when an edited file misses new changes

Once you edit a file by hand, later runs tell you which release items it does not mention. You see this in the check command, the preview comment and the studio Refine screen.

A new review setting for edited files lets you switch from keep to append. Append adds new items without rewording your text. The default, keep, leaves the file whole.

## Keep shipped bundles, or build the site from releases

A new outputs.keep setting saves each shipped bundle on a branch or in a pull request. The site, roundup, voice learn and engagement commands can then still find it.

The site command also takes --from-releases to build from Release zips. With no bundles, site now fails unless you pass --allow-empty.

## List scheduler channels from the command line

The new channels command lists the channels or accounts your configured key can see. Run it as justshipped channels with a target name. It prints the YAML to paste. Add --write to put the ids into your config.

It works with Buffer, Mixpost, Postiz, Publer and Typefully. It only reads.

## Fewer false alarms from the claim check

The claim check no longer flags questions, greetings or calls to action. It also gives the same count across runs on the same commits.

You can accept a sentence for later releases with the review approve command or in the studio. Claim strictness is now a setting with three levels: standard, off and strict.

## A silent model failure now fails the run

If a configured model produces nothing, the run exits 5, prints the cause and leaves your bundle untouched.

- To fall back to rules, pass --allow-rules-fallback, or turn on the matching setting in the model section of your config.
- After a first timeout, later model calls in the run are skipped.
- The check command flags text written by rules only.

## Smaller fixes

- **Cleaner rules-only notes.** Rules-only drafts no longer show trailing pull request numbers in item text. They fold away junk commits such as "wip", and drop a commit and its revert together. The generate command prints a "Rules-only draft" note when no model was used.
- **Tidier init and clearer target errors.** The init command no longer writes the feature card template file unless you pass --template. The publish --plan command shows an invalid target beside the valid plans. A settings: key nested in a target gets a message to move it up. Pass --skip-invalid to send the valid targets anyway. A new app.description key holds your app description, and init leaves app.audience for you to fill in.
- **Approvals that can't reach CI.** The doctor command now fails, and check reports approvals-not-shared, when approvals are required, CI ships, and sharing approvals on the branch is off. Workflows written by init now include a manual run trigger. Doctor also checks that your agent CLI model is installed and signed in.
- **Silent CI and target problems.** Doctor warns when a release tool opens its pull request or release with the default GitHub token, because your Just Shipped workflow never starts in that case. Preview runs no longer cancel a release run. Doctor also checks targets the same way publish --plan does, with plain messages and exit 2.
- **Clearer "Cannot tell the version" error.** The message now names your last tag and prints two commands to copy: justshipped generate --to with that tag, and justshipped generate --version with the next version. With no tags, it says so and gives a command that works. The docs now state that a release tag is not required.

Full project: https://github.com/cwaits6/justshipped