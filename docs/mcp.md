# MCP server for coding agents

`justshipped mcp` lets a coding agent (Claude Code, Codex, Cursor, or any other MCP client) drive Just Shipped: check the setup, generate a release kit, read and edit its files, redraw its images, see what publishing would do, read and set each piece's review, and open the studio for you. It also serves your release notes as read-only [resources](#resources), so an agent answers "what changed?" from them.

It is a local [MCP](https://modelcontextprotocol.io) server that talks over stdin and stdout only. It opens no network port of its own; the `studio` tool starts the studio on `127.0.0.1` and opens it in your browser when the agent asks for it. The server never gives the agent the studio's link or its token. The agent **cannot publish** through it: there is no publish tool. Sending drafts to a scheduler or writing a Release body stays your step, in the studio or with `justshipped publish`.

To teach the agent when and how to use these tools, add the Just Shipped skill too: `npx justshipped init --agent-skill` (see [Getting started](getting-started.md#let-a-coding-agent-run-it)).

The server works on the repository in the folder it starts in, with that folder's `justshipped.config.yaml` (or the file `--config` names when the server starts; the agent cannot change it).

## Setup

The examples run the npm package with `npx`. With Just Shipped installed (`npm i -g justshipped`, or the single-file executable on your `PATH`), use `justshipped` as the command and `["mcp"]` as its arguments instead.

### Claude Code

From the repository:

```sh
claude mcp add justshipped -- npx -y justshipped mcp
```

Or share it with everyone on the project in `.mcp.json` at the repository root:

```json
{
  "mcpServers": {
    "justshipped": {
      "command": "npx",
      "args": ["-y", "justshipped", "mcp"]
    }
  }
}
```

### Codex

```sh
codex mcp add justshipped -- npx -y justshipped mcp
```

Or in `~/.codex/config.toml`:

```toml
[mcp_servers.justshipped]
command = "npx"
args = ["-y", "justshipped", "mcp"]
```

Codex's config is global, so start Codex from the repository the server should work on, or pin a folder with `cwd = "/path/to/pebble"` in that table.

### Cursor

In `.cursor/mcp.json` at the repository root (or `~/.cursor/mcp.json` for every project):

```json
{
  "mcpServers": {
    "justshipped": {
      "command": "npx",
      "args": ["-y", "justshipped", "mcp"]
    }
  }
}
```

### AI keys

The server reads the same environment as `justshipped generate`: a provider key such as `ANTHROPIC_API_KEY`, or a signed-in `claude` or `codex` CLI for the `claude-code` and `codex` providers. Most clients start the server with your environment. If yours starts it with a reduced one, have the client pass the variable through by name rather than pasting the key into its config file. With no key, `generate` runs rules-only, as on the command line.

## Tools

| Tool | Input | What it does |
| --- | --- | --- |
| `status` | none | The checks of [`justshipped doctor`](getting-started.md): git and tags, the config, the model's key, each source and target, the renderer, the browser. Variables are named with whether they are set, never read out. |
| `list_releases` | none | Every bundle in the bundle folder, newest first, with counts and whether it was published. |
| `generate` | `range`, `from`, `to`, `version`, `dry_run`, `no_ai`, `fresh`, `retry_fallbacks` (all optional) | Runs `justshipped generate`. Your edits in an existing bundle are kept unless `fresh` is set. A piece whose inputs did not change keeps its text (`review.unchanged_pieces`). `retry_fallbacks` asks the model only for the files an earlier run wrote by rules. `dry_run` writes nothing. With a model and the default `model.dry_run: estimate`, it calls the model for classify and group only and returns an estimate for the rest. The tool cannot pick the mode: with `model.dry_run: full` in the config, it makes every call a real run makes, which costs a real run. |
| `read_bundle` | `version` (default: the newest) | The release's app, version, range, items, outputs, every file with its size, the files a person edited, and the targets it was published to. |
| `read_file` | `path`, `version` | One bundle file by its bundle-relative path (`changelog.md`, `social/x.md`, `images/feature-card-x.json`). Text comes back as data; a PNG comes back as an image. |
| `write_file` | `path`, `text`, `version` | Replaces a generated file's text. It is saved as a text override, exactly like an edit in your editor or the studio, so the next `generate` keeps it. |
| `rewrite` | `pieces` (bundle paths, 1 to 16), `instruction` (optional, at most 500 characters, or `shorter`, `simpler`, `more-detail`), `version` | Runs `justshipped rewrite`: writes the named pieces again with the model, such as `social/linkedin.md` or `post.md`, and leaves every other file alone. Each new text is saved as an edit made by the model, so the next `generate` keeps it. The instruction reaches the model only inside the voice data block. |
| `render` | `version` | Runs `justshipped render`: draws every image again from its sidecar. Edit a sidecar with `write_file` first to change an image's words. |
| `publish_plan` | `version`, `targets` (target ids) | Runs `justshipped publish --plan`: what each target would do. Nothing is sent and `published.json` is not written. |
| `review` | `version` | Runs `justshipped review --json`: each piece with its id, its state (`approved`, `changes_requested`, or `pending` for not reviewed), who set it and when, whether it was edited since, its comments, and `follows` when it takes another piece's approval (the Site feed follows the changelog by default). |
| `review_approve` | `pieces` (piece ids) or `all`, `by`, `version` | Runs `justshipped review approve`: approves the pieces as they are now, the same record the studio makes. `by` is who approves (default: `git config user.name`). Refused with `review.mcp: read_only`. |
| `review_request_changes` | `pieces`, `comment`, `by`, `version` | Runs `justshipped review request-changes`: sends the pieces back, with an optional comment (at most 4000 characters) kept on each as plain text. Refused with `review.mcp: read_only`. |
| `studio` | `port` (default: a free one) | Starts the studio on `127.0.0.1` and opens it in your browser. The result says only that it was started and opened: no address and no token. It runs until the MCP server stops; asking again opens it again. With `CI=true` there is no browser, so it starts nothing and asks you to run `justshipped studio`. |

A piece id is one the `review` tool lists (`changelog`, `post`, `social-x`), lower-case letters, digits, `-` and `_` only. A `version` is a release version such as `1.2.0`, never a path: the bundle folder is found the way the studio finds it. Refs (`from`, `to`, `range`) may not start with `-`.

## Resources

Two read-only resources hold your release notes, for an agent (or a support bot built on MCP) to answer "what changed?":

| URI | What |
| --- | --- |
| `justshipped://changelog` | Every release's public notes in Markdown, newest first: the same text as the [changelog site's `changelog.md`](site.md#the-markdown-changelog-and-llmstxt), in the first language, with at most the newest 50 releases or 200 KB and a note when older ones are left out. |
| `justshipped://changelog/{version}` | One release's section of it, such as `justshipped://changelog/2.1.0`. Listing resources lists one per release. |

They are read from the bundles in the bundle folder each time, so they need no site to be built or hosted. Like the site, they hold only what a public page shows: never a security, embargoed or excluded change, a team-only item, the support memo, or anything else under `internal/`.

The result is text: the same note as the tools' results, then the JSON `{"changelog": "..."}` (with `version` for one release) between `<untrusted-data>` markers, since the notes are written from collected text. An unknown or malformed version is an error. Resources can only be listed and read: there is no subscription and no way to write through them.

## Safety

- **No publishing.** The only target tool is `publish_plan`, which calls each target's plan and nothing else.
- **No studio access through this server.** The studio's API needs the token in the link it was opened with (or `STUDIO_PASSWORD`). The `studio` tool opens the studio in your browser through a private launch file and never returns the link or the token, so nothing this server hands the agent lets it publish or change the config through the studio. That is a limit of this server, not of the agent: one with a shell can run `justshipped studio` or `justshipped publish` itself, as any program running as you can, so give an agent you do not trust with that no shell.
- **Approvals are a workflow aid, not access control.** The review tools do what `justshipped review` does on the command line, which the agent's shell could run anyway: they write `reviews.json` and send nothing. An approval made through them is recorded under the name in `by`, or your git name when it is left out, so it reads like one you made: have the agent approve only what you asked it to. To turn the two writing tools off, set [`review.mcp: read_only`](config.md#review); `review_approve` and `review_request_changes` then refuse with a fixed sentence and `review` still reads. The agent cannot change that setting through this server. It closes this server's tools only: an agent with a shell can still run `justshipped review approve`, so the setting alone does not make approving a person's act. A comment is a person's text: it is stored as typed, returned as data, and never run.
- **Collected text is data.** Commit messages, pull request bodies and tickets can hold instructions aimed at an AI. Every result that can hold them (`generate`, `list_releases`, `read_bundle`, `read_file`, `render`, `publish_plan`, the three review tools, whose results hold names and comments people typed, the changelog resources, and the error a command or library reports) starts with a note saying so and carries the text as JSON between `<untrusted-data>` markers; a `<` inside is escaped, so the text cannot close the markers itself. `status` returns check names, variable names and booleans only, so it is plain JSON.
- **Paths stay in the bundle.** `read_file` and `write_file` take a bundle-relative path with no `..`, `.` or empty segment and no backslash, and refuse a symbolic link anywhere on the way. `write_file` only writes files the bundle generated.
- **No secrets.** Environment variables are named, never read out. A file, an edit or any result holding text shaped like a credential is refused, the same check the studio makes.
- **Stdout is the protocol.** Logs and warnings go to stderr or into a result's `warnings`.

See [Security](security.md) for what is sent to a model when `generate` runs with one.
