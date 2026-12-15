// SPDX-License-Identifier: Apache-2.0
import {
  closeSync,
  constants,
  fchmodSync,
  fstatSync,
  lstatSync,
  openSync,
  realpathSync,
  writeSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

/** The log file a person named could not be used. The message names the path as they gave it. */
export class LogFileError extends Error {
  override readonly name = "LogFileError";
}

export interface LogFile {
  /** The file, absolute. */
  path: string;
  /** Appends one JSON line. A write that fails is remembered and never thrown. */
  write(
    time: Date,
    level: "info" | "debug" | "warn" | "error",
    event: string,
    fields?: object,
  ): void;
  /** Whether a write failed: the log is then incomplete. */
  failed(): boolean;
  close(): void;
}

export interface OpenLogOptions {
  /** The path as a person gave it, in a flag, `JUSTSHIPPED_LOG` or `cli.log.file`. */
  path: string;
  cwd: string;
  /** The bundle folder, absolute: a log is never written into a bundle. */
  bundleDir: string;
}

function inside(parent: string, child: string): boolean {
  const rel = relative(parent, child);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

function isLink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function real(path: string): string | undefined {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
}

/**
 * Opens the log file for appending, creating it for its owner only. Refused: a path inside
 * the bundle folder, as written or by where its folder really is, a file that is a symbolic
 * link, a folder on the way to it from the working directory that is one, and anything that
 * is not a regular file. Folders above the working directory are not judged as links (a
 * temporary folder is itself a link on some systems), and a missing folder is never created.
 */
export function openLogFile(options: OpenLogOptions): LogFile {
  const shown = JSON.stringify(options.path);
  if (options.path.includes("\0")) throw new LogFileError("The log file path holds a NUL byte.");
  const cwd = resolve(options.cwd);
  const path = resolve(cwd, options.path);
  const bundleDir = resolve(options.bundleDir);
  // By real location too: a linked folder outside the working directory can lead into the bundle.
  const realBundle = real(bundleDir);
  const realFolder = real(dirname(path));
  if (
    inside(bundleDir, path) ||
    (realBundle !== undefined &&
      realFolder !== undefined &&
      inside(realBundle, join(realFolder, basename(path))))
  ) {
    throw new LogFileError(
      `The log file ${shown} is inside the bundle folder. A log is never written into a bundle: name a file elsewhere.`,
    );
  }
  const refused = new LogFileError(
    `The log file ${shown} is, or is reached through, a symbolic link. Name the file itself.`,
  );
  if (inside(cwd, path)) {
    let at = cwd;
    for (const segment of relative(cwd, dirname(path)).split(sep)) {
      if (segment === "") continue;
      at = join(at, segment);
      if (isLink(at)) throw refused;
    }
  }
  // Checked before opening too: where O_NOFOLLOW is missing this is the only check.
  if (isLink(path)) throw refused;
  let fd: number;
  try {
    fd = openSync(
      path,
      // Non-blocking, so a named pipe nobody reads fails here instead of waiting for a reader.
      constants.O_WRONLY |
        constants.O_APPEND |
        constants.O_CREAT |
        (constants.O_NONBLOCK ?? 0) |
        (constants.O_NOFOLLOW ?? 0),
      0o600,
    );
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "ELOOP" || code === "EMLINK") throw refused;
    if (code === "ENXIO") throw new LogFileError(`The log file ${shown} is not a regular file.`);
    const why =
      code === "ENOENT" || code === "ENOTDIR"
        ? "its folder does not exist"
        : code === "EACCES" || code === "EPERM"
          ? "permission was denied"
          : code === "EISDIR"
            ? "it is a folder"
            : `the system said ${typeof code === "string" ? code : "no"}`;
    throw new LogFileError(`The log file ${shown} could not be opened: ${why}.`);
  }
  try {
    if (!fstatSync(fd).isFile()) {
      throw new LogFileError(`The log file ${shown} is not a regular file.`);
    }
    // An existing file may have been made readable by others: a log is its owner's only.
    fchmodSync(fd, 0o600);
  } catch (error) {
    closeSync(fd);
    if (error instanceof LogFileError) throw error;
    throw new LogFileError(`The log file ${shown} could not be made private to its owner.`);
  }
  let broken = false;
  let open = true;
  return {
    path,
    write(time, level, event, fields = {}) {
      if (!open || broken) return;
      try {
        // One JSON object per line: text inside a field can never start a line of its own.
        writeSync(fd, `${JSON.stringify({ time: time.toISOString(), level, event, ...fields })}\n`);
      } catch {
        broken = true;
      }
    },
    failed: () => broken,
    close() {
      if (!open) return;
      open = false;
      try {
        closeSync(fd);
      } catch {
        broken = true;
      }
    },
  };
}
