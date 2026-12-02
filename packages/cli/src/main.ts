#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
import process from "node:process";
import { run } from "./run";

const result = await run(process.argv.slice(2), {
  NO_COLOR: process.env.NO_COLOR,
  CI: process.env.CI,
  isTTY: process.stdout.isTTY === true,
});
if (result.stdout) process.stdout.write(result.stdout);
if (result.stderr) process.stderr.write(result.stderr);
process.exitCode = result.code;
