// SPDX-License-Identifier: Apache-2.0
export {
  applyTextOverrides,
  type DetectEditsOptions,
  detectEdits,
  existingBundle,
  isProsePath,
  type NewestBundleOptions,
  newestBundle,
  readBundle,
  removeStaleFiles,
  type StaleFilesOptions,
  staleFiles,
  withGeneratedText,
  writeBundle,
} from "./bundle";
export { bundleFolderName, localizedPath, safeJoin } from "./paths";
export { assertNoSecrets } from "./secrets";
export { readStoreTexts, type StoreText } from "./store-texts";
export { zipBundle } from "./zip";
