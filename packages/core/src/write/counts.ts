// SPDX-License-Identifier: Apache-2.0
// Rounding shared by every count the writer is given: an error tracker's impact (#126) and an
// item's feature usage (#127).

/** Two significant digits from 100 up (1,234 is 1,200); smaller counts as they are. */
export function roughly(count: number): number {
  if (!Number.isFinite(count) || count < 100) return Math.max(0, Math.round(count));
  const step = 10 ** (Math.floor(Math.log10(count)) - 1);
  return Math.round(count / step) * step;
}
