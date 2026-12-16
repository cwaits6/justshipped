// SPDX-License-Identifier: Apache-2.0
import type { Config } from "@justshipped/sdk";
import { type FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ApiError,
  type FieldIssue,
  getConfig,
  getEnvStatus,
  getPlugins,
  type PluginInfo,
  patchConfig,
} from "../api.js";
import { savedHere } from "../shell/ConfigNotice.js";
import { type Announce, errorMessage } from "../util.js";
import { AddPlugin } from "./AddPlugin.js";
import { BrandFinder } from "./BrandFinder.js";
import { brandWarnings } from "./contrast.js";
import { SchemaForm } from "./SchemaForm.js";
import { diff, fieldId, isPlain, type JsonSchema, type Plain, validate } from "./schema.js";
import { VoiceProfile } from "./VoiceProfile.js";
import { outputsDraft, ownChannels, WhatToMake } from "./WhatToMake.js";

const text = (title: string, more: JsonSchema = {}): JsonSchema => ({
  type: "string",
  title,
  ...more,
});
const lines = (title: string, more: JsonSchema = {}): JsonSchema => ({
  type: "array",
  items: { type: "string" },
  title,
  description: "One per line.",
  ...more,
});
const group = (title: string, properties: Record<string, JsonSchema>, required?: string[]) => ({
  type: "object",
  title,
  properties,
  ...(required ? { required } : {}),
});

const HEX = "^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$";
const color = (title: string) => text(title, { pattern: HEX, format: "color" });
const font = (title: string) =>
  group(title, { file: text("Font file"), name: text("Font name") }, ["file", "name"]);

const APP: JsonSchema = group("App", {
  name: text("App name", { minLength: 1 }),
  site: text("Site", { format: "uri" }),
  description: text("What the app is", {
    description: "A sentence or two. Background for the writer, not who reads the notes.",
    maxLength: 600,
  }),
  audience: text("Who reads the notes", { description: "A sentence or two about them." }),
  audiences: lines("Groups of readers", {
    minItems: 1,
    description:
      "One per line. Changes for the group named “public” go in the notes; add your own groups, such as admins, to sort changes for them.",
  }),
});

const VOICE: JsonSchema = group("Voice", {
  tone: text("Tone"),
  rules: lines("Writing rules"),
  banned_words: lines("Banned words"),
  examples: lines("Examples", { description: "Paths to past notes you like, one per line." }),
});

const BRAND: JsonSchema = group("Brand", {
  colors: group("Colors", {
    primary: color("Primary"),
    accent: color("Accent"),
    ink: color("Ink (background)"),
    paper: color("Paper (text)"),
  }),
  fonts: group("Fonts", { heading: font("Heading font"), body: font("Body font") }),
  logo: text("Logo", { description: "Where the logo file is in your project." }),
});

const RULES: JsonSchema = group("Rules", {
  internal_commit_types: lines("Commit types kept out of the notes"),
  internal_paths: lines("Folders kept out of the notes"),
  internal_authors: lines("Authors kept out of the notes"),
  labels: group("Labels", {
    public: text("Label that lists a change"),
    skip: text("Label that leaves a change out"),
    embargo: text("Label that holds a change back"),
    security: text("Label for security fixes"),
  }),
  security: group("Security", {
    paths: lines("Folders with security code"),
    line: text("Line that covers security fixes"),
  }),
  min_public_importance: {
    type: "integer",
    title: "Lowest importance listed on its own",
    minimum: 1,
    maximum: 5,
  },
  generic_line: text("Line that covers small fixes"),
});

const REVIEW: JsonSchema = group("Review", {
  require_approval: {
    type: "boolean",
    title: "Send only approved pieces",
    description: "A piece nobody approved is held back from every place to share.",
  },
  feed_approval: {
    enum: ["changelog", "own", "none"],
    title: "How the Site feed is approved",
    description:
      "changelog: it follows the changelog's approval. own: it is approved on its own. none: it is never held back.",
  },
  share_on_branch: {
    type: "boolean",
    title: "Share approvals on the bundle branch",
    description:
      "So the team can review through the release pull request. The branch may be public.",
  },
  edited_files: {
    enum: ["keep", "append"],
    title: "A file you edited, when new items arrive",
    description:
      "keep: leave it as you left it. append: add the new items at the end of their section.",
  },
  item_renames: {
    enum: ["rewrite", "mark"],
    title: "An item you renamed",
    description:
      "rewrite: every piece uses your words on the next run. mark: only say it is not applied yet.",
  },
  unchanged_pieces: {
    enum: ["keep", "rewrite"],
    title: "A piece whose changes did not change",
    description:
      "keep: keep its words and ask the model nothing. rewrite: write it again every run.",
  },
});

/** The plain values of `outputs` this page sets beside "What to make". Never the video program. */
const RELEASE: JsonSchema = group("Release", {
  languages: lines("Languages", {
    minItems: 1,
    description:
      "Language tags, one per line, such as en or pt-BR. The first is written first; each other one is translated from it.",
  }),
  versions: group("Notes for the team", {
    support: group("Support memo", {
      enabled: {
        type: "boolean",
        title: "Write a memo for support and sales",
        description: "In internal/support.md, never sent to a public place.",
      },
    }),
    developer: group("Developer notes", {
      enabled: {
        type: "boolean",
        title: "Write notes for developers who build on the app",
        description: "In developer.md.",
      },
    }),
  }),
  video: group("Video", {
    enabled: {
      type: "boolean",
      title: "Make short clips",
      description: "Vertical and square clips from the release's frames, made on this computer.",
    },
    shapes: lines("Shapes", {
      minItems: 1,
      description: "vertical (1080×1920), square (1080×1080), or both, one per line.",
    }),
    max_seconds: {
      type: "integer",
      title: "Longest clip, in seconds",
      minimum: 15,
      maximum: 60,
    },
  }),
});

/** The keys of `outputs` the Release section edits. */
function releaseDraft(config: Config): Plain {
  const outputs = (config.outputs ?? {}) as Partial<Config["outputs"]>;
  return {
    languages: [...(outputs.languages ?? ["en"])],
    versions: {
      support: { enabled: outputs.versions?.support?.enabled ?? false },
      developer: { enabled: outputs.versions?.developer?.enabled ?? false },
    },
    video: {
      enabled: outputs.video?.enabled ?? false,
      shapes: [...(outputs.video?.shapes ?? ["vertical", "square"])],
      max_seconds: outputs.video?.max_seconds ?? 30,
    },
  };
}

const RELEASE_KEYS = ["languages", "versions", "video"] as const;

const PROVIDERS = ["anthropic", "openai", "google", "openrouter", "ollama", "claude-code", "codex"];
/** The model plugin settings the config's `model` section has a place for. */
const MODEL_PLUGIN_KEYS = ["api_key_env", "base_url"];
const MODEL_PLUGIN_FALLBACK: Record<string, JsonSchema> = {
  api_key_env: text("Api key env"),
  base_url: text("Base url", { format: "uri" }),
};

/** The key variable each provider reads when `api_key_env` is not set. Matches the core's `KEY_ENV`. */
const KEY_ENV: Record<string, string> = {
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

function modelSchema(provider: unknown, plugins: PluginInfo[]): JsonSchema {
  const id = provider === "claude-code" || provider === "codex" ? provider : "ai-sdk";
  const plugin = plugins.find((candidate) => candidate.kind === "model" && candidate.id === id);
  const schema = plugin?.settingsSchema as JsonSchema | undefined;
  const offered = schema?.properties ?? (id === "ai-sdk" ? MODEL_PLUGIN_FALLBACK : {});
  const fromPlugin: Record<string, JsonSchema> = Object.fromEntries(
    MODEL_PLUGIN_KEYS.flatMap((key) => (offered[key] ? [[key, offered[key]] as const] : [])),
  );
  // With no name set the provider's default is read, so its badge is shown for it.
  const keyEnv = typeof provider === "string" ? KEY_ENV[provider] : undefined;
  if (fromPlugin.api_key_env && keyEnv !== undefined) {
    fromPlugin.api_key_env = { ...fromPlugin.api_key_env, default: keyEnv };
  }
  return group("Model", {
    provider: { enum: PROVIDERS, title: "Provider" },
    ...fromPlugin,
    classify_model: text("Model for sorting"),
    write_model: text("Model for writing"),
    max_tokens: { type: "integer", title: "Token cap per run", exclusiveMinimum: 0 },
    send_diffs: { type: "boolean", title: "Send diffs to the model" },
    diff_limits: DIFF_LIMITS,
    visible_text: VISIBLE_TEXT,
    exclude_paths: lines("Paths never sent to the model"),
  });
}

/*
 * Shown and editable whether or not diffs are sent, so they can be set before turning it on;
 * the description says they do nothing while it is off. Bounds and defaults match the config
 * schema (`model.diff_limits`, `model.visible_text`).
 */
const DIFF_LIMITS: JsonSchema = {
  ...group("Diff limits", {
    per_file: {
      type: "integer",
      title: "Largest diff of one file (bytes)",
      exclusiveMinimum: 0,
      default: 4000,
    },
    per_change: {
      type: "integer",
      title: "Largest diff of one change (bytes)",
      exclusiveMinimum: 0,
      default: 12000,
    },
    per_run: {
      type: "integer",
      title: "Most diff text in one run (bytes)",
      exclusiveMinimum: 0,
      default: 100000,
    },
  }),
  description:
    "Used only when Send diffs to the model is on. A token is about 4 bytes of diff text, and each diff is sent twice (sorting, then grouping): at the default caps a run adds at most about 50,000 input tokens on the sorting model. The words a user sees, pulled from each diff, count against the same caps.",
};

const VISIBLE_TEXT: JsonSchema = {
  ...group("Words a user sees", {
    enabled: {
      type: "boolean",
      title: "Point the writer at words a user sees in each diff",
      default: true,
    },
    per_change: {
      type: "integer",
      title: "Most words kept per change",
      minimum: 1,
      maximum: 50,
      default: 8,
    },
  }),
  description:
    "Used only when Send diffs to the model is on. On-screen text, routes and setting names a change's diff added, read by rules and given to the writer as data.",
};

const SECTIONS = ["app", "voice", "brand", "model", "rules", "review"] as const;
const LISTS = [
  { key: "sources", kind: "source", title: "Where changes come from", add: "Add a source" },
  { key: "targets", kind: "target", title: "Places to share", add: "Add a place to share" },
] as const;
const GLOSSARY = "voice.glossary";

const entryName = (entry: unknown) => (isPlain(entry) ? (entry.id ?? entry.plugin) : undefined);

/**
 * The list `saved` with the unsaved edits made to `before` in `edited` laid over it, matched by
 * entry name: an entry edited keeps the settings edited (and the saved value of the rest), one
 * removed stays out, and one `before` lacks
 * (the entry just added, or one another writer added) is taken as saved. With no edit, or with
 * names that do not tell entries apart, it is `saved`.
 */
function withEdits(before: unknown, edited: unknown, saved: unknown): unknown {
  if (!Array.isArray(before) || !Array.isArray(edited) || !Array.isArray(saved)) return saved;
  if (diff(before, edited) === undefined) return saved;
  const names = before.map(entryName);
  const editedNames = edited.map(entryName);
  const unique = (list: unknown[]) =>
    list.every((name) => typeof name === "string") && new Set(list).size === list.length;
  if (!unique(names) || !unique(editedNames)) return saved;
  return saved.flatMap((entry) => {
    const at = names.indexOf(entryName(entry));
    if (at < 0) return [entry];
    const mine = edited[editedNames.indexOf(names[at])];
    if (mine === undefined) return [];
    // Only the settings edited here are laid over the saved entry, so a setting another writer
    // changed meanwhile stays.
    return [applyPatch(entry, diff(before[at], mine))];
  });
}

/** `value` with a patch from `diff` applied: `null` removes a key, an object goes deeper. */
function applyPatch(value: unknown, patch: unknown): unknown {
  if (patch === undefined) return value;
  if (!isPlain(patch) || !isPlain(value)) return patch;
  const next: Plain = { ...value };
  for (const [key, change] of Object.entries(patch)) {
    if (change === null) delete next[key];
    else next[key] = applyPatch(value[key], change);
  }
  return next;
}

function draftOf(config: Config): Plain {
  const source = config as unknown as Plain;
  const keys = [...SECTIONS, ...LISTS.map((list) => list.key)];
  return {
    ...structuredClone(Object.fromEntries(keys.map((key) => [key, source[key]]))),
    outputs: { ...outputsDraft(config), ...releaseDraft(config) },
  };
}

function glossaryText(config: Config): string {
  return Object.entries(config.voice?.glossary ?? {})
    .map(([term, avoid]) => `${term}: ${avoid.join(", ")}`)
    .join("\n");
}

function parseGlossary(source: string): { glossary: Record<string, string[]>; error?: string } {
  const glossary: Record<string, string[]> = {};
  for (const [index, raw] of source.split("\n").entries()) {
    const line = raw.trim();
    if (line === "") continue;
    const colon = line.indexOf(":");
    const term = colon < 0 ? "" : line.slice(0, colon).trim();
    if (term === "" || term === "__proto__") {
      return { glossary, error: `Line ${index + 1} needs the form "term: word, word".` };
    }
    glossary[term] = line
      .slice(colon + 1)
      .split(",")
      .map((word) => word.trim())
      .filter((word) => word !== "");
  }
  return { glossary };
}

function plain(value: unknown): Plain {
  return isPlain(value) ? value : {};
}

function entries(value: unknown): Plain[] {
  return Array.isArray(value) ? value.filter(isPlain) : [];
}

function settingsOf(entry: Plain): Plain {
  const { plugin: _plugin, id: _id, ...settings } = entry;
  return settings;
}

interface Loaded {
  config: Config;
  plugins: PluginInfo[];
  env: Record<string, boolean>;
}

interface SettingsProps {
  announce: Announce;
  /** A section to scroll to once the settings are loaded, such as `brand`. */
  section?: string;
  /** Called with the config as it is after a save, so the rest of the studio can follow. */
  onSaved?: (config: Config) => void;
}

export function Settings({ announce, section: focusSection, onSaved }: SettingsProps) {
  const [loaded, setLoaded] = useState<Loaded>();
  const [loadError, setLoadError] = useState<string>();
  const [draft, setDraft] = useState<Plain>({});
  const [glossary, setGlossary] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [summary, setSummary] = useState<string[]>([]);
  const [saving, setSaving] = useState(false);
  // A channel of the person's own stays listed for the visit, even once it is turned off.
  const [own, setOwn] = useState<string[]>([]);
  const [focusFirstError, setFocusFirstError] = useState(0);
  const form = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    try {
      const [config, plugins, env] = await Promise.all([getConfig(), getPlugins(), getEnvStatus()]);
      setLoaded({ config, plugins, env });
      setDraft(draftOf(config));
      setOwn(ownChannels(config));
      setGlossary(glossaryText(config));
      setLoadError(undefined);
    } catch (caught) {
      setLoadError(errorMessage(caught));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const ready = loaded !== undefined;
  useEffect(() => {
    if (!ready || focusSection === undefined) return;
    document.getElementById(`settings-${focusSection}`)?.scrollIntoView?.({ block: "start" });
  }, [ready, focusSection]);

  // After the messages are on the page, so the first field marked invalid can be found.
  useEffect(() => {
    if (focusFirstError === 0) return;
    form.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus();
  }, [focusFirstError]);

  const plugins = loaded?.plugins ?? [];
  const model = plain(draft.model);
  const modelForm = useMemo(() => modelSchema(model.provider, plugins), [model.provider, plugins]);

  const schemaFor = (kind: string, entry: Plain) =>
    plugins.find((plugin) => plugin.kind === kind && plugin.id === entry.plugin)?.settingsSchema as
      | JsonSchema
      | undefined;

  const setSection = (key: string, next: unknown) =>
    setDraft((current) => ({ ...current, [key]: next }));

  function fail(issues: FieldIssue[], message?: string) {
    const atField: Record<string, string> = {};
    const elsewhere: string[] = [];
    for (const issue of issues) {
      // A problem inside a setting shown as one control (a list, the glossary) belongs to that control.
      let path = issue.path;
      while (path !== "" && !document.getElementById(fieldId(path))) {
        path = path.includes(".") ? path.slice(0, path.lastIndexOf(".")) : "";
      }
      if (path === "") elsewhere.push(`${issue.path || "Config"}: ${issue.message}`);
      else atField[path] ??= issue.message;
    }
    const count = Object.keys(atField).length;
    setErrors(atField);
    setSummary([
      ...(count > 0
        ? [
            `${count === 1 ? "1 setting needs" : `${count} settings need`} a change. See the message at the field.`,
          ]
        : []),
      ...(issues.length === 0 && message ? [message] : []),
      ...elsewhere,
    ]);
    setFocusFirstError((tick) => tick + 1);
    announce("Settings were not saved.");
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (!loaded || saving) return;
    const parsed = parseGlossary(glossary);
    const issues: FieldIssue[] = [
      ...validate(APP, draft.app, "app"),
      ...validate(VOICE, draft.voice, "voice"),
      ...(parsed.error ? [{ path: GLOSSARY, message: parsed.error }] : []),
      ...validate(BRAND, draft.brand, "brand"),
      ...validate(modelForm, draft.model, "model"),
      ...validate(RULES, draft.rules, "rules"),
      ...validate(REVIEW, draft.review, "review"),
      ...validate(RELEASE, plain(draft.outputs), "outputs"),
      ...LISTS.flatMap(({ key, kind }) =>
        entries(draft[key]).flatMap((entry, index) =>
          validate(schemaFor(kind, entry), settingsOf(entry), `${key}.${index}`),
        ),
      ),
    ];
    if (issues.length > 0) {
      fail(issues);
      return;
    }
    const next = { ...draft, voice: { ...plain(draft.voice), glossary: parsed.glossary } };
    const patch = diff(draftOf(loaded.config), next);
    setErrors({});
    setSummary([]);
    if (!isPlain(patch)) {
      announce("Nothing to save.");
      return;
    }
    setSaving(true);
    try {
      const config = await savedHere(() => patchConfig(patch));
      // The names may have changed; a failure here leaves the earlier badges in place.
      const env = await getEnvStatus().catch(() => loaded.env);
      setLoaded({ ...loaded, config, env });
      setDraft(draftOf(config));
      setOwn((seen) => [...new Set([...seen, ...ownChannels(config)])]);
      onSaved?.(config);
      announce("Settings saved.");
    } catch (caught) {
      fail(caught instanceof ApiError ? caught.issues : [], errorMessage(caught));
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) {
    return (
      <div className="page settings">
        <h1>Settings</h1>
        {loadError ? (
          <p className="error">
            Could not load the settings: {loadError}{" "}
            <button type="button" onClick={() => void load()}>
              Try again
            </button>
          </p>
        ) : (
          <p>Loading…</p>
        )}
      </div>
    );
  }

  const shared = { errors, envStatus: loaded.env };
  const section = (key: (typeof SECTIONS)[number], schema: JsonSchema) => (
    <SchemaForm
      schema={schema}
      value={plain(draft[key])}
      onChange={(next) => setSection(key, next)}
      path={key}
      {...shared}
    />
  );
  const warnings = brandWarnings(plain(plain(draft.brand).colors));
  const glossaryId = fieldId(GLOSSARY);
  const glossaryError = errors[GLOSSARY];

  return (
    <form ref={form} className="page settings" noValidate onSubmit={(event) => void save(event)}>
      <h1>Settings</h1>
      <p className="sub">Saved in your project's settings file.</p>
      {summary.length > 0 && (
        <div role="alert" className="error">
          {summary.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      )}

      <section aria-labelledby="settings-outputs">
        <h2 id="settings-outputs">What to make</h2>
        <WhatToMake
          value={plain(draft.outputs)}
          own={own}
          onChange={(next) => setSection("outputs", next)}
        />
      </section>

      <section aria-labelledby="settings-release">
        <h2 id="settings-release">Languages, notes for the team and video</h2>
        <SchemaForm
          schema={RELEASE}
          value={Object.fromEntries(RELEASE_KEYS.map((key) => [key, plain(draft.outputs)[key]]))}
          onChange={(next) => setSection("outputs", { ...plain(draft.outputs), ...next })}
          path="outputs"
          {...shared}
        />
        <p className="hint">
          The video program, its settings and a voice-over run code on this computer, so they are
          set in the settings file.
        </p>
      </section>

      <section aria-labelledby="settings-review">
        <h2 id="settings-review">Review</h2>
        {section("review", REVIEW)}
      </section>

      <section aria-labelledby="settings-app">
        <h2 id="settings-app">App</h2>
        {section("app", APP)}
      </section>

      <section aria-labelledby="settings-voice">
        <h2 id="settings-voice">Voice</h2>
        {section("voice", VOICE)}
        <div className="field">
          <label htmlFor={glossaryId}>Glossary</label>
          <textarea
            id={glossaryId}
            rows={3}
            value={glossary}
            aria-invalid={glossaryError ? true : undefined}
            aria-describedby={`${glossaryId}-hint${glossaryError ? ` ${glossaryId}-error` : ""}`}
            onChange={(event) => setGlossary(event.target.value)}
          />
          <p id={`${glossaryId}-hint`} className="hint">
            One term per line, then the words to avoid for it: <code>habit: routine, task</code>
          </p>
          {glossaryError && (
            <p id={`${glossaryId}-error`} className="error">
              {glossaryError}
            </p>
          )}
        </div>
        <VoiceProfile announce={announce} />
      </section>

      <section aria-labelledby="settings-brand">
        <h2 id="settings-brand">Brand</h2>
        <BrandFinder
          value={plain(draft.brand)}
          onChange={(next) => setSection("brand", next)}
          announce={announce}
        />
        {section("brand", BRAND)}
        <div role="status">
          {warnings.map((warning) => (
            <p key={warning} className="warning">
              Warning: {warning}
            </p>
          ))}
        </div>
      </section>

      <section aria-labelledby="settings-templates">
        <h2 id="settings-templates">Image templates</h2>
        <p className="hint">
          Change the layout of your images, their words, colors and spacing, without code.
        </p>
        <p>
          <a className="btn sm" href="#/templates">
            Open image templates
          </a>
        </p>
      </section>

      <section aria-labelledby="settings-rules">
        <h2 id="settings-rules">Rules</h2>
        {section("rules", RULES)}
      </section>

      <section aria-labelledby="settings-model">
        <h2 id="settings-model">Model</h2>
        {section("model", modelForm)}
      </section>

      {LISTS.map(({ key, kind, title, add }) => {
        const list = entries(draft[key]);
        return (
          <section key={key} aria-labelledby={`settings-${key}`}>
            <h2 id={`settings-${key}`}>{title}</h2>
            {list.length === 0 && <p className="empty">None yet.</p>}
            {list.map((entry, index) => {
              const schema = schemaFor(kind, entry);
              const name = `${String(entry.plugin)}${entry.id ? ` (${String(entry.id)})` : ""}`;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: entries are not added, removed or reordered here
                <fieldset key={index}>
                  <legend>{name}</legend>
                  {schema ? (
                    <SchemaForm
                      schema={schema}
                      value={settingsOf(entry)}
                      onChange={(next) =>
                        setSection(
                          key,
                          list.map((other, at) =>
                            at === index
                              ? {
                                  plugin: entry.plugin,
                                  ...(entry.id === undefined ? {} : { id: entry.id }),
                                  ...next,
                                }
                              : other,
                          ),
                        )
                      }
                      path={`${key}.${index}`}
                      {...shared}
                    />
                  ) : (
                    <p className="hint">
                      This one has no form here. Change it in the settings file.
                    </p>
                  )}
                </fieldset>
              );
            })}
            <AddPlugin
              kind={kind}
              label={add}
              plugins={plugins}
              envStatus={loaded.env}
              announce={announce}
              onAdded={(config) => {
                // Written at once. The draft takes the saved list (with anything another writer
                // added) and keeps this list's unsaved edits, so the next Save still sends them.
                setLoaded((current) => (current ? { ...current, config } : current));
                const before = draftOf(loaded.config)[key];
                setDraft((current) => ({
                  ...current,
                  [key]: withEdits(before, current[key], draftOf(config)[key]),
                }));
                onSaved?.(config);
                void getEnvStatus()
                  .then((env) => setLoaded((current) => (current ? { ...current, env } : current)))
                  .catch(() => {});
              }}
            />
          </section>
        );
      })}

      <p className="settings-save">
        <button type="submit" className="primary" disabled={saving}>
          {saving ? "Saving…" : "Save settings"}
        </button>
      </p>
    </form>
  );
}
