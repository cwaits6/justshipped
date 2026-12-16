# justshipped

Release notes nobody has to write. Dev notes in, changelog and social posts out.

Just Shipped turns the commits, pull requests and tickets in a release into material regular people can read: a plain-language changelog, a longer post, social posts per channel, App Store and Play "What's New" text, a feed and branded images. Everything lands in a **release bundle**, a folder of plain files you review before anything goes public. You bring your own AI key, use a local agent CLI on your subscription, or use none. It never posts to a social network live: social posts go to schedulers as drafts.

```sh
npx justshipped init
npx justshipped generate --dry-run --no-ai
npx justshipped generate --no-ai
npx justshipped studio
```

With a model set up, `generate --dry-run` calls it only to sort and group the changes, then prints an estimate of what the rest of the run would send and cost. With `model.dry_run: full` in the config, or `--dry-run=full`, it makes every call a real run would and throws the text away, which costs a real run.

Needs Node 22 or newer. Single-file executables and a Docker image are on the [releases page](https://github.com/cwaits6/justshipped/releases).

| Command | What it does |
| --- | --- |
| `init` | Write a starter config from what the repo already says |
| `brand` | Find the app's logo, colors and fonts in the repo |
| `generate [range]` | Collect, classify and write a release bundle |
| `render [bundle]` | Re-render images from their sidecars |
| `rewrite <piece>...` | Write one or more pieces again, leaving the rest as they are |
| `review [bundle]` | Show which pieces are approved |
| `studio` | Open the local web app to refine a bundle; `--from-branch <version>` first fetches a preview's bundle from its branch |
| `preview` | Show a release PR its notes: bundle branch and comment; `--local` rehearses it, writing the comment to a file and pushing nothing |
| `ship` | Write the Release body from the bundle and attach its zip; `--plan` rehearses it, saying what each target would do and sending nothing |
| `pull <version>` | Fetch a preview's bundle from its `justshipped/<version>` branch into the bundle folder, to refine it |
| `publish [bundle]` | Send a bundle to its targets; social posts go as drafts |
| `channels <target>` | List the channels a scheduler's key can see |
| `plugins` | List plugins and check their settings |
| `doctor` | Check git, config, keys and browser |

- [Getting started](https://github.com/cwaits6/justshipped/blob/main/docs/getting-started.md)
- [Configuration](https://github.com/cwaits6/justshipped/blob/main/docs/config.md)
- [The studio](https://github.com/cwaits6/justshipped/blob/main/docs/studio.md)
- [Running in CI](https://github.com/cwaits6/justshipped/blob/main/docs/ci.md)
- [Plugins](https://github.com/cwaits6/justshipped/blob/main/docs/plugins.md)

Apache-2.0.
