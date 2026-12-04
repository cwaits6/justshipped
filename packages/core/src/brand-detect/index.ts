// SPDX-License-Identifier: Apache-2.0
export {
  BRAND_FIELDS,
  type BrandEvidence,
  type BrandField,
  type DetectBrandOptions,
  type DetectedBrand,
  type DetectedFont,
  detectBrand,
  MAX_LOGO_BYTES,
} from "./detect";
export { logoDataUrl, MAX_PREVIEW_BYTES } from "./preview";
export {
  DEFAULT_WALK_LIMITS,
  type RepoFile,
  type RepoReader,
  repoReader,
  type WalkLimits,
} from "./repo";
