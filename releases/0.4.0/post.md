# Just Shipped 0.4.0

This release makes setup easier and failures louder. You can now list your scheduler channels from the command line, doctor catches more silent set-up problems, and the "unknown version" error tells you what to run next.

## New: justshipped channels <target> lists your scheduler channels

Finding channel or account ids used to mean digging through a scheduler's dashboard or API. Now you run justshipped channels <target>. It uses the key named by the target's *_env setting and lists every channel or account that key can see, with name, network, and id. Then it prints the YAML to paste into your config.

Want it done for you? Add the --write option (off by default). It puts the ids into your YAML config, and:

- Your comments and formatting stay.
- Existing mappings are not overwritten.
- Nothing is written unless the config stays valid.

It works for Buffer, Mixpost, Postiz, Publer, and Typefully. It makes read-only requests and never prints your key.

## Fixed: doctor catches silent CI and target set-up failures

Some set-up mistakes used to fail without a word. Two are now covered.

**A token problem in CI.** Say release-please, Changesets, or semantic-release opens its pull request or release with the default token GitHub gives workflows. GitHub then does not start other workflows from that event, so a Just Shipped workflow waiting on pull request or release events never runs. The doctor command now warns about this. The warning names the file and the fix. It never changes the exit code.

**Target checks.** The doctor command and publish --plan now check targets the same way. A missing value, such as the repository, gets a plain message. The doctor command now exits with code 2 on this, like publish does.

Also fixed: preview runs are now cancelled only for pull requests. This stops the double run. A release run is never cancelled.

## Improved: a clearer error when the version is unknown

The "Cannot tell the version" error now names your last tag and prints two commands you can copy:

- justshipped generate --to <last tag> for the last release
- justshipped generate --version <next> for unreleased work

If you have no tags, the error says so and gives a command that works without them. The exit code is still 4. The docs now also state that a release tag is not required.