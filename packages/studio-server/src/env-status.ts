// SPDX-License-Identifier: Apache-2.0
import { z } from "zod";
import type { Studio } from "./studio";

const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

function isPlain(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Every string under a key ending `_env`, at any depth. */
function namesIn(value: unknown, into: Set<string>): void {
  if (Array.isArray(value)) {
    for (const entry of value) namesIn(entry, into);
    return;
  }
  if (!isPlain(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (key.endsWith("_env") && typeof entry === "string") into.add(entry);
    else namesIn(entry, into);
  }
}

/** The default name of each `*_env` setting of the plugins the config's entries name. */
function defaultNames(studio: Studio, into: Set<string>): void {
  const used = [
    ...studio.config.sources.map((entry) => ({ kind: "source", id: entry.plugin })),
    ...studio.config.targets.map((entry) => ({ kind: "target", id: entry.plugin })),
  ];
  for (const plugin of studio.plugins) {
    if (!used.some((entry) => entry.kind === plugin.kind && entry.id === plugin.id)) continue;
    let schema: unknown;
    try {
      schema = z.toJSONSchema(plugin.settings);
    } catch {
      continue;
    }
    const properties = isPlain(schema) && isPlain(schema.properties) ? schema.properties : {};
    for (const [key, property] of Object.entries(properties)) {
      if (key.endsWith("_env") && isPlain(property) && typeof property.default === "string") {
        into.add(property.default);
      }
    }
  }
}

/**
 * Whether each environment variable the config refers to is set. A value is read only to
 * see that it is not empty; nothing but the name and a boolean leaves this function.
 */
export function envStatus(studio: Studio): Record<string, boolean> {
  const names = new Set<string>();
  namesIn(studio.config, names);
  defaultNames(studio, names);
  // A value pasted where a name belongs is not looked up, and not echoed back as a key.
  const valid = [...names].filter((name) => ENV_NAME.test(name)).sort();
  return Object.fromEntries(valid.map((name) => [name, (studio.env(name) ?? "") !== ""]));
}
