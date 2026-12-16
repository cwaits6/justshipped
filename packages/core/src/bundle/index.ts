// SPDX-License-Identifier: Apache-2.0
export {
  applyTextOverrides,
  type DetectEditsOptions,
  detectEdits,
  existingBundle,
  isProsePath,
  type NewestBundleOptions,
  newestBundle,
  type ReadBundleOptions,
  readBundle,
  removeStaleFiles,
  type StaleFilesOptions,
  staleFiles,
  withGeneratedText,
  writeBundle,
} from "./bundle";
export {
  type BundleCopyOptions,
  INTERNAL_DIR,
  isInternalPath,
  namesInternal,
  needsCopy,
  publicRelease,
  SUPPORT_MEMO,
  targetSeesInternal,
  withPublicBundle,
  withPublicFolder,
  withTargetBundle,
} from "./internal";
export {
  insideBundle,
  type LinkCheckOptions,
  linkOnBundlePath,
  readInsideBundle,
} from "./links";
export { bundleFolderName, localizedPath, safeJoin } from "./paths";
export {
  isRequesterPath,
  REQUESTERS_DIR,
  readRequesterNotes,
  removeRequesterNotes,
  requesterFileName,
  saveRequesterNotes,
} from "./requesters";
export { assertNoSecrets } from "./secrets";
export { readStoreTexts, type StoreText } from "./store-texts";
export { zipBundle } from "./zip";
