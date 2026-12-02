// SPDX-License-Identifier: Apache-2.0
// The only module that talks to the studio server. Every path is relative to the page,
// so the app works wherever the server mounts it and never calls another host.
import type { Config, Override, ReleaseBundle, TargetPlugin } from "@justshipped/sdk";

export interface BundleSummary {
  version: string;
  date: string;
  counts: { changes: number; items: number; public: number; folded: number };
  published: boolean;
}

export interface BundleDetail {
  release: ReleaseBundle;
  /** Text files of the bundle, keyed by bundle-relative path. */
  files: Record<string, string>;
}

export interface OverridePatch {
  add?: Override[];
  remove?: Override[];
}

export type RegenerateInstruction = "shorter" | "simpler" | "more-detail" | (string & {});

export interface RegenerateRequest {
  /** `all`, an output key (`changelog`, `social:<channel>`), or `changelog#<block index>`. */
  target: string;
  instruction?: RegenerateInstruction;
}

export type TargetPlan = Awaited<ReturnType<TargetPlugin["plan"]>>;
export type PublishResult = Awaited<ReturnType<TargetPlugin["publish"]>>;

export interface PushResult {
  commit: string;
}

export interface PluginInfo {
  id: string;
  kind: string;
  settingsSchema?: unknown;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

const segment = encodeURIComponent;
const bundlePath = (version: string, rest = "") => `api/bundles/${segment(version)}${rest}`;
const filePath = (path: string) => path.split("/").map(segment).join("/");

async function request(path: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(path, init);
  if (response.ok) return response;
  let message = `${response.status} ${response.statusText}`.trim();
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object") {
      const { error, message: text } = body as { error?: unknown; message?: unknown };
      if (typeof error === "string") message = error;
      else if (typeof text === "string") message = text;
    }
  } catch {
    // Not JSON: keep the status line.
  }
  throw new ApiError(response.status, message);
}

async function json<T>(path: string, init?: RequestInit): Promise<T> {
  return (await (await request(path, init)).json()) as T;
}

function send(method: string, body?: unknown): RequestInit {
  if (body === undefined) return { method };
  return { method, headers: { "content-type": "application/json" }, body: JSON.stringify(body) };
}

export function listBundles(): Promise<BundleSummary[]> {
  return json("api/bundles");
}

export function getBundle(version: string): Promise<BundleDetail> {
  return json(bundlePath(version));
}

export async function patchOverrides(version: string, patch: OverridePatch): Promise<void> {
  await request(bundlePath(version, "/overrides"), send("PATCH", patch));
}

export async function putFile(version: string, path: string, text: string): Promise<void> {
  await request(bundlePath(version, `/files/${filePath(path)}`), {
    method: "PUT",
    headers: { "content-type": "text/plain; charset=utf-8" },
    body: text,
  });
}

export async function regenerate(version: string, body: RegenerateRequest): Promise<void> {
  await request(bundlePath(version, "/regenerate"), send("POST", body));
}

export async function render(version: string): Promise<void> {
  await request(bundlePath(version, "/render"), send("POST"));
}

export function getPlan(version: string, targetId: string): Promise<TargetPlan> {
  return json(bundlePath(version, `/targets/${segment(targetId)}/plan`));
}

export function publish(version: string, targetId: string): Promise<PublishResult> {
  return json(bundlePath(version, `/targets/${segment(targetId)}/publish`), send("POST"));
}

export function push(version: string): Promise<PushResult> {
  return json(bundlePath(version, "/push"), send("POST"));
}

export function zipUrl(version: string): string {
  return bundlePath(version, "/zip");
}

/** Where the browser reads a bundle file (an image) from. */
export function fileUrl(version: string, path: string): string {
  return bundlePath(version, `/files/${filePath(path)}`);
}

export function getConfig(): Promise<Config> {
  return json("api/config");
}

export function getPlugins(): Promise<PluginInfo[]> {
  return json("api/plugins");
}
