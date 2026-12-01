// SPDX-License-Identifier: Apache-2.0
// The core must stay runtime-agnostic: no Bun APIs. `bun run check:boundaries` enforces it.
export { brand } from "./brand";
export { ExitCode } from "./exit-codes";
