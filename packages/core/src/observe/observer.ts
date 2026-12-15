// SPDX-License-Identifier: Apache-2.0
import type { Logger, Usage } from "@justshipped/sdk";
import type { Stage } from "../ai/budget";

/** A step of a run a person waits on, named as it starts. */
export type RunStage =
  | "collect"
  | "read"
  | "classify"
  | "group"
  | "write"
  | "images"
  | "languages"
  | "versions"
  | "requesters"
  | "docs"
  | "clips"
  | "claims"
  | "bundle";

export interface StageEvent {
  stage: RunStage;
  /** How many things the stage works on, when that is known as it starts. */
  count?: number | undefined;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/**
 * The words for a stage, the same on the command line and in the studio. Fixed words and a
 * count only: never collected text, so it is safe to print and to send to the browser.
 */
export function stageLabel(event: StageEvent): string {
  const count =
    event.count === undefined || !Number.isSafeInteger(event.count) || event.count < 0
      ? undefined
      : event.count;
  const of = (one: string, many: string, bare: string) =>
    count === undefined ? bare : plural(count, one, many);
  switch (event.stage) {
    case "collect":
      return "Collecting changes...";
    case "read":
      return "Reading the releases...";
    case "classify":
      return `Sorting ${of("change", "changes", "the changes")}...`;
    case "group":
      return `Grouping ${of("change", "changes", "the changes")}...`;
    case "write":
      return `Writing ${of("item", "items", "the notes")}...`;
    case "images":
      return "Drawing images...";
    case "languages":
      return `Translating into ${of("language", "languages", "other languages")}...`;
    case "versions":
      return "Writing the versions for other readers...";
    case "requesters":
      return "Writing notes for the people who asked...";
    case "docs":
      return "Proposing docs updates...";
    case "clips":
      return `Making ${of("clip", "clips", "clips")}...`;
    case "claims":
      return "Checking sentences...";
    case "bundle":
      return "Writing the bundle...";
  }
}

export interface ModelRequestEvent {
  stage: Stage;
  plugin: string;
  model: string;
  /** Holds collected text: untrusted, and for a person's eyes only as data. */
  system: string;
  prompt: string;
  /** 0 for the first try, 1 for the one retry after a reply that failed its schema. */
  attempt: number;
}

export interface ModelResponseEvent {
  stage: Stage;
  plugin: string;
  model: string;
  attempt: number;
  usage: Usage;
  ms: number;
}

export interface ModelFailureEvent {
  stage: Stage;
  plugin: string;
  model: string;
  attempt: number;
  /** The plugin's message, already redacted. */
  detail: string;
  ms: number;
}

export interface ModelObserver {
  /**
   * Called before each attempt reaches the plugin. Returning `"skip"` means the plugin is not
   * called: the caller gets a `ModelSkippedError` and goes on by rules.
   */
  request?(event: ModelRequestEvent): undefined | "skip";
  response?(event: ModelResponseEvent): void;
  failure?(event: ModelFailureEvent): void;
}

/**
 * What a run reports while it works. The core never prints or writes a log: whoever started
 * the run decides what to do with these. Text that arrives through `log` comes from plugins
 * and can hold anything, a secret included: redact it before showing it.
 */
export interface RunObserver {
  stage?(event: StageEvent): void;
  model?: ModelObserver | undefined;
  log?(level: "debug" | "info", message: string): void;
}

/** A reporter that throws never fails the run it reports on. */
export function report(call: () => void): void {
  try {
    call();
  } catch {
    // Nothing to do: the run goes on.
  }
}

/** Tells the observer a stage starts. */
export function startStage(
  observe: RunObserver | undefined,
  stage: RunStage,
  count?: number,
): void {
  const listener = observe?.stage;
  if (listener === undefined) return;
  report(() => listener.call(observe, count === undefined ? { stage } : { stage, count }));
}

/** A plugin logger whose warnings go to `warn` and whose quieter lines go to the observer. */
export function observedLogger(
  warn: (message: string) => void,
  observe: RunObserver | undefined,
): Logger {
  const say = (level: "debug" | "info") => (message: string) => {
    const listener = observe?.log;
    if (listener !== undefined) report(() => listener.call(observe, level, message));
  };
  return { debug: say("debug"), info: say("info"), warn, error: warn };
}
