// SPDX-License-Identifier: Apache-2.0
// Installs the packed SDK into a scratch project the way a user would, then type-checks it
// under `moduleResolution: nodenext` and imports it with plain Node. Run after `bun run build`.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

// Throws rather than exiting, so the finally block below still removes the scratch dir.
function run(cmd: string[], cwd: string): string {
  const proc = Bun.spawnSync(cmd, { cwd, stdout: "pipe", stderr: "pipe" });
  if (!proc.success) {
    throw new Error(`$ ${cmd.join(" ")}\n${proc.stdout.toString()}${proc.stderr.toString()}`);
  }
  return proc.stdout.toString().trim();
}

const work = mkdtempSync(join(tmpdir(), "justshipped-sdk-consumer-"));
try {
  const sdkDir = resolve("packages/sdk");
  const tarball = join(
    work,
    run(["npm", "pack", "--silent", "--pack-destination", work], sdkDir).split("\n").pop() ?? "",
  );
  const app = join(work, "app");
  run(["mkdir", "-p", app], work);
  writeFileSync(
    join(app, "package.json"),
    JSON.stringify({ name: "consumer", private: true, type: "module" }),
  );
  writeFileSync(
    join(app, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        module: "nodenext",
        moduleResolution: "nodenext",
        target: "es2023",
        strict: true,
        noEmit: true,
        skipLibCheck: false,
        lib: ["es2023", "dom"],
      },
      include: ["index.ts"],
    }),
  );
  writeFileSync(
    join(app, "index.ts"),
    `import { Config, defineSourcePlugin } from "@justshipped/sdk";
import { z } from "zod";
export const plugin = defineSourcePlugin({
  id: "consumer", kind: "source", version: "0.0.0",
  settings: z.object({ repo: z.string() }),
  async collect(_ctx, _range, settings) { return settings.repo ? [] : []; },
});
export const config = Config.parse({});
`,
  );
  run(["npm", "install", "--silent", "--no-audit", "--no-fund", tarball, "typescript@7.0.2"], app);
  run(["npx", "tsc", "-p", "tsconfig.json"], app);
  run(
    [
      "node",
      "--input-type=module",
      "-e",
      "const m = await import('@justshipped/sdk'); if (typeof m.Config.parse !== 'function') process.exit(1)",
    ],
    app,
  );
  console.log("sdk consumer ok (nodenext types + Node import)");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  rmSync(work, { recursive: true, force: true });
}
