# @justshipped/sdk

Types, Zod schemas and helpers for writing [Just Shipped](https://github.com/cwaits6/justshipped) plugins: sources, models, renderers, image models and targets.

```sh
npm install @justshipped/sdk
```

It exports the plugin interfaces and the schemas for the config file, `release.json`, the exec protocol, the webhook payload and the "What's New" text. The generated JSON Schema files are under `@justshipped/sdk/schemas/*`.

A plugin from npm is named in the config by its package name and loaded with `import()`. [Writing plugins](https://github.com/cwaits6/justshipped/blob/main/docs/plugins.md) walks through a target in TypeScript, the exec protocol for other languages, and testing with a recorded `fetch`.

Apache-2.0.
