// SPDX-License-Identifier: Apache-2.0
// Builds a named fixture repository in a temp folder and prints its path, so the CLI can be
// run against it by hand or in CI. The folder is left in place.
import { buildFixtureRepo, type FixtureName, fixtureNames } from "../packages/core/src/testing";

const name = process.argv[2];
if (!fixtureNames.includes(name as FixtureName)) {
  console.error(`Usage: bun scripts/fixture-repo.ts <${fixtureNames.join("|")}>`);
  process.exit(1);
}
const repo = await buildFixtureRepo(name as FixtureName);
console.log(repo.dir);
