# Exec plugin example: a Python target

`target.py` is a target plugin written in Python with the standard library only. It writes the bundle's changelog to the file named by its `path` setting.

## The protocol

An exec plugin is any program. For each call the host starts it once, writes one request as a line of JSON on stdin, and reads one response as JSON from stdout:

```json
{ "protocol": 1, "kind": "target", "method": "publish", "settings": { "path": "notes.md" }, "payload": { "bundle": { "dir": "/work/.justshipped/1.4.0" } } }
```

```json
{ "ok": true, "result": { "links": [], "ids": { "path": "/work/notes.md" } } }
```

```json
{ "ok": false, "error": { "message": "settings.path is required", "code": "settings" } }
```

- Print nothing but the response on stdout. Lines on stderr go to the Just Shipped log.
- The program is started with an argument list, never through a shell, in the working directory of the run, with the run's environment. Read secrets from the env vars your settings name.
- The host kills the program when the timeout passes (120 s by default) or the run is cancelled.
- The schemas are `exec-request.schema.json` and `exec-response.schema.json` in `@justshipped/sdk/schemas`.

| kind | method | payload | result |
| --- | --- | --- | --- |
| source | `collect` | `{ range: { from, to } }` | a list of changes |
| model | `complete` | `{ model, system, prompt, schema? }` (`schema` is JSON Schema) | `{ text?, object?, usage: { input, output } }` |
| renderer | `render` | `{ job: { template, fields, width, height } }` | `{ files: [{ path, base64 }] }` |
| target | `plan` | `{ bundle: { dir } }` | `{ summary, actions }` |
| target | `publish` | `{ bundle: { dir } }` | `{ links: [{ label, url }], ids }` |

## Try it by hand

With a Pebble bundle in `.justshipped/1.4.0`:

```sh
echo '{"protocol":1,"kind":"target","method":"publish","settings":{"path":"notes.md"},"payload":{"bundle":{"dir":".justshipped/1.4.0"}}}' \
  | python3 examples/exec-python-target/target.py
```

## From TypeScript

```ts
const target = execPlugin({
  kind: "target",
  command: ["python3", "examples/exec-python-target/target.py"],
  timeout_ms: 30_000,
});
await target.publish(ctx, { dir: ".justshipped/1.4.0" }, { path: "notes.md" });
```
