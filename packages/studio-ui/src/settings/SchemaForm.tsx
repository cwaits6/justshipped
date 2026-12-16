// SPDX-License-Identifier: Apache-2.0
import { useState } from "react";
import { type Field, fieldId, fieldsOf, isPlain, type JsonSchema, type Plain } from "./schema.js";

export interface SchemaFormProps {
  schema: JsonSchema | undefined;
  value: Plain;
  onChange: (next: Plain) => void;
  /** The dot path of `value` in the config; each field's path is this plus its key. */
  path: string;
  /** Messages by field path. */
  errors: Record<string, string>;
  /** Whether each named environment variable is set. Names only: no value reaches the browser. */
  envStatus: Record<string, boolean>;
}

/** Native controls for an object schema. An unset optional setting is left out of the value. */
export function SchemaForm({ schema, value, onChange, path, errors, envStatus }: SchemaFormProps) {
  const set = (key: string, next: unknown) => {
    const copy = { ...value };
    if (next === undefined) delete copy[key];
    else copy[key] = next;
    onChange(copy);
  };
  return (
    <>
      {fieldsOf(schema).map((field) => (
        <FieldRow
          key={field.key}
          field={field}
          value={value[field.key]}
          onChange={(next) => set(field.key, next)}
          path={path === "" ? field.key : `${path}.${field.key}`}
          errors={errors}
          envStatus={envStatus}
        />
      ))}
    </>
  );
}

interface FieldRowProps {
  field: Field;
  value: unknown;
  onChange: (next: unknown) => void;
  path: string;
  errors: Record<string, string>;
  envStatus: Record<string, boolean>;
}

function FieldRow({ field, value, onChange, path, errors, envStatus }: FieldRowProps) {
  const { schema, label } = field;
  const id = fieldId(path);
  const error = errors[path];
  const hint = schema.description;
  const fallback = schema.default;

  if (field.kind === "object") {
    return (
      <fieldset aria-describedby={hint ? `${id}-hint` : undefined}>
        <legend>{label}</legend>
        {hint && (
          <p className="hint" id={`${id}-hint`}>
            {hint}
          </p>
        )}
        <SchemaForm
          schema={schema}
          value={isPlain(value) ? value : {}}
          onChange={(next) =>
            onChange(Object.keys(next).length === 0 && !field.required ? undefined : next)
          }
          path={path}
          errors={errors}
          envStatus={envStatus}
        />
      </fieldset>
    );
  }
  if (field.kind === "unsupported") {
    return <p className="hint">{label}: change this in the settings file.</p>;
  }

  const envName =
    field.kind === "env"
      ? typeof value === "string" && value !== ""
        ? value
        : typeof fallback === "string"
          ? fallback
          : ""
      : "";
  const describedBy =
    [error ? `${id}-error` : "", hint ? `${id}-hint` : "", field.kind === "env" ? `${id}-env` : ""]
      .filter(Boolean)
      .join(" ") || undefined;
  const common = {
    id,
    "aria-invalid": error ? (true as const) : undefined,
    "aria-describedby": describedBy,
    "aria-required": field.required || undefined,
  };
  const text = `${label}${field.required ? " (required)" : ""}`;

  let control: React.ReactNode;
  switch (field.kind) {
    case "boolean":
      control = (
        <input
          {...common}
          type="checkbox"
          checked={typeof value === "boolean" ? value : fallback === true}
          onChange={(event) => onChange(event.target.checked)}
        />
      );
      break;
    case "number":
    case "integer":
      control = (
        <input
          {...common}
          type="number"
          step={field.kind === "integer" ? 1 : "any"}
          min={schema.minimum}
          max={schema.maximum !== undefined && schema.maximum < 1e9 ? schema.maximum : undefined}
          placeholder={typeof fallback === "number" ? String(fallback) : undefined}
          value={typeof value === "number" && !Number.isNaN(value) ? value : ""}
          onChange={(event) =>
            onChange(event.target.value === "" ? undefined : Number(event.target.value))
          }
        />
      );
      break;
    case "enum":
      control = (
        <select
          {...common}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        >
          {(!field.required || typeof value !== "string") && (
            <option value="">
              {typeof fallback === "string" ? `Default (${fallback})` : "Not set"}
            </option>
          )}
          {field.options?.map((option) => (
            <option key={option} value={option}>
              {option}
            </option>
          ))}
        </select>
      );
      break;
    case "strings":
      control = (
        <LinesInput
          common={common}
          value={Array.isArray(value) ? value.map(String) : undefined}
          fallback={Array.isArray(fallback) ? fallback.map(String) : []}
          onChange={onChange}
        />
      );
      break;
    default:
      if (schema.format === "color") {
        const colorShown =
          typeof value === "string" && value !== ""
            ? value
            : typeof fallback === "string" && fallback !== ""
              ? fallback
              : undefined;
        control = (
          <span className="color-field" data-unset={colorShown === undefined ? "" : undefined}>
            <input
              type="color"
              aria-label={`${label}: pick a color`}
              title={colorShown === undefined ? "Not set" : undefined}
              value={fullHex(colorShown ?? "#ffffff")}
              onChange={(event) => onChange(event.target.value)}
            />
            <input
              {...common}
              type="text"
              className="mono"
              autoComplete="off"
              spellCheck={false}
              placeholder="#rrggbb"
              value={typeof value === "string" ? value : ""}
              onChange={(event) =>
                onChange(event.target.value === "" ? undefined : event.target.value)
              }
            />
          </span>
        );
        break;
      }
      control = (
        <input
          {...common}
          type="text"
          className={field.kind === "env" ? "mono" : undefined}
          autoComplete="off"
          spellCheck={field.kind === "env" ? false : undefined}
          placeholder={typeof fallback === "string" ? fallback : undefined}
          value={typeof value === "string" ? value : ""}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        />
      );
  }

  return (
    <div className={field.kind === "boolean" ? "field field-check" : "field"}>
      {field.kind === "boolean" && control}
      <label htmlFor={id}>{text}</label>
      {field.kind !== "boolean" && control}
      {field.kind === "env" && (
        <p id={`${id}-env`} className="hint">
          The name of an environment variable, never its value.{" "}
          {envName !== "" && <EnvBadge name={envName} status={envStatus[envName]} />}
        </p>
      )}
      {hint && (
        <p id={`${id}-hint`} className="hint">
          {hint}
        </p>
      )}
      {error && (
        <p id={`${id}-error`} className="error">
          {error}
        </p>
      )}
    </div>
  );
}

/** A hex color as the color picker takes it (`#rrggbb`); grey when unset or not a color. */
function fullHex(value: unknown): string {
  if (typeof value !== "string") return "#808080";
  const short = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(value);
  if (short)
    return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`.toLowerCase();
  return /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : "#808080";
}

function EnvBadge({ name, status }: { name: string; status: boolean | undefined }) {
  const state = status === undefined ? "unknown" : status ? "set" : "unset";
  const words = { set: "set", unset: "not set", unknown: "checked after saving" }[state];
  return (
    <span className={`badge badge-${state}`}>
      <span className="mono">{name}</span>: {words}
    </span>
  );
}

interface LinesInputProps {
  common: React.TextareaHTMLAttributes<HTMLTextAreaElement>;
  value: string[] | undefined;
  fallback: string[];
  onChange: (next: string[]) => void;
}

/** One string per line. The text is kept as typed, so a line break is not lost mid-edit. */
function LinesInput({ common, value, fallback, onChange }: LinesInputProps) {
  const [text, setText] = useState(() => (value ?? []).join("\n"));
  return (
    <textarea
      {...common}
      rows={Math.max(2, Math.min(8, text.split("\n").length))}
      placeholder={value === undefined ? fallback.join("\n") : undefined}
      value={text}
      onChange={(event) => {
        setText(event.target.value);
        onChange(
          event.target.value
            .split("\n")
            .map((line) => line.trim())
            .filter((line) => line !== ""),
        );
      }}
    />
  );
}
