// SPDX-License-Identifier: Apache-2.0

export {
  DOCS_LIMITS,
  type DocsLimits,
  type DocsPage,
  docsRoot,
  listDocsPages,
  underDocsPaths,
} from "./pages";
export { applyUnifiedDiff, parseUnifiedDiff } from "./patch";
export { proseOnlyProblem } from "./prose";
export {
  DOCS_BRANCH,
  DOCS_TARGET_PLUGIN,
  type DocsTargetRun,
  docsPagesToSend,
  docsPullRequestText,
  docsTargetRun,
} from "./pull-request";
export { type PickedPage, pagesForItems, shownChangesOf } from "./select";
export {
  DOCS_UPDATES_DIR,
  type DocsEdit,
  docsPrompt,
  docsUpdatePath,
  isDocsUpdatePath,
  proposeDocsEdits,
} from "./write";
