// SPDX-License-Identifier: Apache-2.0
// **Add a source** and **Add a place to share**: pick a plugin that ships with Just Shipped and
// fill in its settings. Only the plugins the server marks addable are offered; a command to run
// or a plugin from elsewhere stays a hand edit of the settings file. Keys are named by their
// environment variables (`*_env`), never typed in.
import type { Config } from "@justshipped/sdk";
import { type SyntheticEvent, useId, useState } from "react";
import { ApiError, addPlugin, type PluginInfo } from "../api.js";
import { type Announce, errorMessage } from "../util.js";
import { SchemaForm } from "./SchemaForm.js";
import { type JsonSchema, type Plain, validate } from "./schema.js";

interface AddPluginProps {
  kind: "source" | "target";
  /** What the button says, such as "Add a place to share". */
  label: string;
  plugins: readonly PluginInfo[];
  envStatus: Record<string, boolean>;
  announce: Announce;
  /** Called with the config as it is after the entry was added. */
  onAdded: (config: Config) => void;
}

const NAME = /^[a-z0-9][a-z0-9-]{0,39}$/;

export function AddPlugin({ kind, label, plugins, envStatus, announce, onAdded }: AddPluginProps) {
  const offered = plugins.filter((plugin) => plugin.kind === kind && plugin.addable === true);
  const [open, setOpen] = useState(false);
  const [chosen, setChosen] = useState("");
  const [name, setName] = useState("");
  const [settings, setSettings] = useState<Plain>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string>();
  const [adding, setAdding] = useState(false);
  const id = useId();
  const path = `add-${kind}`;
  const plugin = offered.find((candidate) => candidate.id === chosen);
  const schema = plugin?.settingsSchema as JsonSchema | undefined;

  if (offered.length === 0) return null;
  if (!open) {
    return (
      <p>
        <button type="button" className="btn sm" onClick={() => setOpen(true)}>
          {label}
        </button>
      </p>
    );
  }

  function close() {
    setOpen(false);
    setChosen("");
    setName("");
    setSettings({});
    setErrors({});
    setProblem(undefined);
  }

  async function add(event: SyntheticEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (plugin === undefined || adding) return;
    const issues = [
      ...validate(schema, settings, path),
      ...(name !== "" && !NAME.test(name)
        ? [{ path: `${path}-name`, message: "Use lowercase letters, digits and dashes." }]
        : []),
    ];
    if (issues.length > 0) {
      setErrors(Object.fromEntries(issues.map((issue) => [issue.path, issue.message])));
      setProblem("Some settings need a change. See the message at the field.");
      return;
    }
    setAdding(true);
    try {
      const config = await addPlugin({
        kind,
        plugin: plugin.id,
        ...(name === "" ? {} : { id: name }),
        settings,
      });
      announce(`Added ${plugin.id}.`);
      close();
      onAdded(config);
    } catch (caught) {
      const fromServer = caught instanceof ApiError ? caught.issues : [];
      setErrors(
        Object.fromEntries(fromServer.map((issue) => [`${path}.${issue.path}`, issue.message])),
      );
      setProblem(errorMessage(caught));
      announce(`Could not add ${plugin.id}.`);
    } finally {
      setAdding(false);
    }
  }

  return (
    // A form of its own inside the settings form would not be valid HTML, so it is a group.
    <fieldset
      className="add-plugin"
      aria-labelledby={`${id}-legend`}
      onKeyDown={(event) => {
        // Enter in a field adds the plugin rather than saving the whole settings form.
        if (event.key === "Enter" && event.target instanceof HTMLInputElement) {
          event.preventDefault();
          void add(event);
        }
      }}
    >
      <legend id={`${id}-legend`}>{label}</legend>
      <div className="field">
        <label htmlFor={`${id}-plugin`}>Plugin</label>
        <select
          id={`${id}-plugin`}
          value={chosen}
          onChange={(event) => {
            setChosen(event.target.value);
            setSettings({});
            setErrors({});
            setProblem(undefined);
          }}
        >
          <option value="">Choose one…</option>
          {offered.map((candidate) => (
            <option key={candidate.id} value={candidate.id}>
              {candidate.id}
            </option>
          ))}
        </select>
        <p className="hint">
          Only plugins that ship with Just Shipped. A command to run, or a plugin from elsewhere, is
          added in the settings file.
        </p>
      </div>
      {plugin !== undefined && (
        <>
          <div className="field">
            <label htmlFor={`${id}-name`}>Name (optional)</label>
            <input
              id={`${id}-name`}
              value={name}
              aria-invalid={errors[`${path}-name`] ? true : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <p className="hint">Needed only when the list already has {plugin.id}.</p>
            {errors[`${path}-name`] && <p className="error">{errors[`${path}-name`]}</p>}
          </div>
          {schema ? (
            <SchemaForm
              schema={schema}
              value={settings}
              onChange={setSettings}
              path={path}
              errors={errors}
              envStatus={envStatus}
            />
          ) : (
            <p className="hint">This one has no form here. Add it in the settings file.</p>
          )}
          <p className="hint">
            For a key, name the environment variable that holds it. The key itself is never typed
            here.
          </p>
        </>
      )}
      {problem && (
        <p role="alert" className="error">
          {problem}
        </p>
      )}
      <p>
        <button
          type="button"
          className="primary sm"
          disabled={plugin === undefined || schema === undefined || adding}
          onClick={(event) => void add(event)}
        >
          {adding ? "Adding…" : "Add"}
        </button>{" "}
        <button type="button" className="btn sm" onClick={close}>
          Cancel
        </button>
      </p>
    </fieldset>
  );
}
