// SPDX-License-Identifier: Apache-2.0
// The area rules the widget and the changelog site's search share. scripts/gen-script.ts puts
// this file, without these header lines, in place of the `// @include areas.js` line of each
// script, so both read areas the same way and neither loads another file.

/** Area ids from a list or a string of them (`"streaks reminders"`). */
// biome-ignore lint/correctness/noUnusedVariables: used by the scripts that include this file
function listOf(value) {
  const list = typeof value === "string" ? value.split(/[\s,]+/) : value;
  return Array.isArray(list) ? list.filter((id) => typeof id === "string" && id !== "") : [];
}

/** Whether an item (with its `areas` ids) touches one of the `wanted` ones, a Set. */
// biome-ignore lint/correctness/noUnusedVariables: used by the scripts that include this file
function touches(item, wanted) {
  return item.areas.some((id) => wanted.has(id));
}
