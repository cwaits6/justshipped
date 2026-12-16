// SPDX-License-Identifier: Apache-2.0

export { type PlaceBy, type PlacedBy, placeRelease, tagDates } from "./dates";
export {
  existingRoundup,
  isRoundupFolder,
  ROUNDUP_JSON,
  ROUNDUPS_DIR,
  readRoundup,
  writeRoundup as writeRoundupBundle,
} from "./manifest";
export { RoundupError, type RoundupPeriod, roundupPeriod } from "./period";
export {
  RELEASE_ONLY_TARGETS,
  roundupAsRelease,
  roundupVersion,
  withRoundupAsRelease,
} from "./publish";
export { type RenderRoundupOptions, renderRoundup } from "./render";
export { ROUNDUP_TEMPLATE, type RoundupOptions, type RoundupResult, roundup } from "./roundup";
export {
  cappedNotes,
  hiddenSinceWritten,
  type RoundupCandidate,
  type RoundupRelease,
  readRoundupSources,
  repeatsPrivateText,
  shownItems,
} from "./sources";
export {
  ROUNDUP_MAX_ITEMS,
  type RoundupWriteInput,
  type RoundupWriteResult,
  rankByRules,
  writeRoundup as writeRoundupPieces,
} from "./write";
