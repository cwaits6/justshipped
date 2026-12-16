# First-party plugins

Each plugin is its own workspace package (`plugins/<kind>-<name>`, for example `plugins/source-git`) implementing an interface from `@justshipped/sdk`. Plugins here are bundled into the CLI and the executables. A plugin that talks to a service, such as `voice-kokoro` (a Kokoro text-to-speech server the user runs), only sends requests to it: nothing here bundles or downloads a model, weights or a container.

Rules for every plugin:

- Web-standard APIs only. No `Bun.*` and no `bun:` imports (`bun run check:boundaries` enforces this).
- No network or real keys in tests. Use the injected `ctx.fetch` and recorded payloads.
- Collected text is untrusted data. Never execute it or build shell commands or file paths from it unsanitized.
- Scheduler targets create drafts or needs-approval posts only. Never live or scheduled posts.
- A plugin that reaches a service the user runs takes its address as a checked http or https setting, and rebuilds any error as plain text that names the status and the address's origin, never the answer's body, a header or a key.
