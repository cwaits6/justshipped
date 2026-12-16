// SPDX-License-Identifier: Apache-2.0
// Test-only helpers for workspace packages, imported as `@justshipped/core/testing`. Never
// re-export from the core's public entry.
//
// Scripts run this file with plain `bun`, before the SDK is built, so nothing here may load
// `@justshipped/sdk` at run time. Helpers that do get a subpath of their own, as
// `./testing/bundle` and `./testing/launch` have.

export { type FakeModel, type FakeReply, fakeModel } from "./fake-model";
export {
  type FakeVoice,
  type FakeVoiceOptions,
  fakeVoice,
  mp3Payload,
  wavPayload,
} from "./fake-voice";
export { buildFixtureRepo, type FixtureRepo, isolatedGitEnv } from "./fixture-repo";
export { type FixtureName, fixtureNames } from "./fixtures";
export { readZip } from "./zip";
