# Studio

The studio is a local web app for refining a bundle. It reads and writes the bundle folder with the same code as `justshipped generate`: there is no database, and the bundle stays on your computer. Two things send data out: writing a file again with a cloud model sends release information to that model (see [Security](security.md#what-is-sent-to-a-model)), and publishing sends the bundle to a target.

```sh
justshipped studio          # http://127.0.0.1:4800
justshipped studio --open   # also opens the browser
justshipped studio --port 4900 --config pebble.config.yaml
```

Generate a bundle first (`justshipped generate`). Stop the studio with Ctrl+C.

## Screens

Each release has four tabs:

| Tab | What you do there |
| --- | --- |
| Sorting | Move each change between public, folded, internal and excluded, with the mouse or the arrow keys, and see what decided each one and why. Security and embargoed changes cannot be moved. |
| Changelog | Click a paragraph to edit it, or have it written again: shorter, simpler, more detail, or by an instruction of your own. |
| Social | Edit each channel's post against its length limit, and re-render the images. |
| Export and publish | Download the bundle as a zip, see what each target would do, send drafts to your targets, and **Push to release**. |

**Settings** edits the config file: app, voice, brand, rules, and each configured plugin's settings, drawn from the plugin's own schema. Comments in the YAML file are kept. A setting ending in `_env` shows whether that environment variable is set, never its value.

## What is saved, and where

Everything you change is saved in the bundle itself:

- Moving a change stores an **override** in `release.json`.
- Editing text saves the file. Because it no longer matches its generated-file hash, it is a text override, exactly as if you had edited it in any editor.

So the next `justshipped generate`, on your computer or in CI, keeps your decisions. `justshipped generate --fresh` discards them.

Writing a file again needs a model. With no model, one output or one block is left unchanged, and a full regeneration writes by rules only.

## Push to release

On the Export and publish tab, **Push to release** commits the bundle's text files to the bundle branch `justshipped/<version>` and pushes with plain git and your own credentials. That is the branch `justshipped ship` publishes from: see [Release flow](release-flow.md).

## Publishing from the studio

The studio runs the same targets as `justshipped publish` and records what they made in the same `published.json`, so a draft made in one place is updated, not duplicated, by the other. Scheduler targets only ever create drafts.

## Reaching it from another computer

By default the studio listens on `127.0.0.1`, this computer only. To listen elsewhere, pass `--host` with the address other computers will type to reach this one, and set a password; without the password it does not start:

```sh
STUDIO_PASSWORD=... justshipped studio --host 192.168.1.20
```

The browser then asks for the password (any user name). Requests whose `Host` or `Origin` does not name the address the studio is bound to are refused, which is the guard against other web pages reaching it. For the same reason `--host 0.0.0.0` listens on every address but answers 403 to a browser on another computer, whose requests name the computer's real address: bind to that address instead. See [Security](security.md#the-studio).
