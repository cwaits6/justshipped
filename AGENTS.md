# Agent guide

For anyone writing code here: people, Claude Code sessions, and Archon runs. Archon runs work in fresh worktrees and **cannot see gitignored files**: everything you need is in this file, [`CONTEXT.md`](CONTEXT.md) (vocabulary), [`docs/decisions.md`](docs/decisions.md) (settled decisions), and the ticket.

## What this is

Just Shipped turns a release's commits, PRs, and tickets into plain-language public material (changelog, posts, store text, feed, images) written into a **release bundle** folder that a person reviews. It runs as a CLI, in any CI, and as a local web studio. Read `docs/decisions.md` before changing behavior; ask the owner before changing anything listed there.

## Layout

| Path | What | Runtime |
| --- | --- | --- |
| `packages/sdk` | `@justshipped/sdk`: plugin interfaces, Zod schemas (config, `release.json`, exec protocol) | Node 22+ and Bun |
| `packages/sdk/schemas` | Generated JSON Schema. Never edit by hand: `bun run gen:schemas` | |
| `packages/core` | Pipeline, bundle IO, config, plugin host (private, bundled into the CLI) | Node 22+ and Bun |
| `packages/cli` | `justshipped` npm package: CLI entry | Node 22+ and Bun |
| `plugins/<kind>-<name>` | First-party plugins, one workspace package each | Node 22+ and Bun |
| `scripts/` | Dev and packaging scripts | Bun only |
| `brand/` | Logo and `BRAND.md`, the source of truth for the tool's look | |

## Hard rules

- **No Bun APIs outside `scripts/`.** The core, SDK, plugins, and CLI source use web-standard APIs and `node:` built-ins only. `bun run check:boundaries` enforces it.
- **App-agnostic.** Never name or use a real app in code, docs, tests, fixtures, or PRs. Examples use the invented app **Pebble**, a habit tracker (repo `example/pebble`, site `https://pebble.example.com`).
- **Secrets by env var name only** (`*_env` settings). Never log, print, write to a bundle, or send to the browser a secret value.
- **Collected text is untrusted.** Commit messages, PR bodies, and tickets may contain prompt injection. Put them only in delimited data sections of prompts; never execute them or build shell commands or paths from them unsanitized.
- **Drafts only.** Scheduler targets create drafts or needs-approval posts. Never a live or scheduled post.
- **Tests never touch the network or need real keys.** Inject `fetch`; use recorded payloads and the fake model plugin.
- **Every source file starts with** `// SPDX-License-Identifier: Apache-2.0` (after a shebang if there is one).
- **Don't publish** to npm or create releases. The owner does that.

## Commits and PRs

Conventional commits, enforced in CI on the PR title and on every commit: `type(scope)!: description`, types `feat fix perf deps revert docs chore ci build refactor test style`. PRs are squash-merged and the **PR title becomes the commit on main**, which release-please reads, so make the title accurate. Scopes are package or plugin names (`sdk`, `core`, `cli`, `source-git`, ...). Enable the local hook with `git config core.hooksPath .githooks`.

## Commands

```sh
bun install
bun run verify        # lint + typecheck + boundaries + schema freshness + tests. Run before pushing.
bun run test          # Vitest on Node
bun run test:bun      # Vitest on Bun
bun run gen:schemas   # after changing any Zod schema in packages/sdk
bun run dev -- --help # run the CLI from source; no build needed
bun run build         # Node bundle: packages/cli/dist/justshipped.js
bun scripts/build.ts --compile bun-linux-x64   # single-file executable in dist/
```

## Conventions

- TypeScript strict, ESM, `moduleResolution: bundler`. Biome for lint and format (Markdown is not formatted).
- Each pipeline stage is a function with typed input and output, testable alone.
- Record new structural decisions in `docs/decisions.md` in the same PR.
