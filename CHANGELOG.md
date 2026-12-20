# Changelog

## [0.4.1](https://github.com/cwaits6/justshipped/compare/0.4.0...0.4.1) (2026-12-20)


### Bug Fixes

* **renderer-satori:** end image text on a whole word ([#269](https://github.com/cwaits6/justshipped/issues/269)) ([2e27150](https://github.com/cwaits6/justshipped/commit/2e27150053018a73b92fdd9a42d92f5b707423e5))
* **studio:** show when an image has not been drawn yet and draw it on request ([#268](https://github.com/cwaits6/justshipped/issues/268)) ([18c0410](https://github.com/cwaits6/justshipped/commit/18c04109b192275b1a5c5b007536758d712b2b55))

## [0.4.0](https://github.com/cwaits6/justshipped/compare/0.3.0...0.4.0) (2026-12-19)


### Features

* **cli:** build a read-only launch kit page from a release bundle ([#259](https://github.com/cwaits6/justshipped/issues/259)) ([59d3964](https://github.com/cwaits6/justshipped/commit/59d39649edccc6007b712a49e498f3a8d57ccb6d))
* **cli:** let init ask what to set up and write the forge source, model and bundle choice ([#247](https://github.com/cwaits6/justshipped/issues/247)) ([8b6fbe2](https://github.com/cwaits6/justshipped/commit/8b6fbe2a56a089c68a441fe22f24b679f55198eb))
* **cli:** let readiness block a ship, approve pieces from the pull request, and say which command finishes the job ([#252](https://github.com/cwaits6/justshipped/issues/252)) ([f47a30b](https://github.com/cwaits6/justshipped/commit/f47a30b2e69fe1057d987c2a29decf743588e6fe))
* **cli:** list scheduler channels with the configured key ([#229](https://github.com/cwaits6/justshipped/issues/229)) ([4eef94f](https://github.com/cwaits6/justshipped/commit/4eef94f78e34880a0249937fc909620d3aa24806))
* **cli:** list what still needs a person after drafts are created ([#236](https://github.com/cwaits6/justshipped/issues/236)) ([6bc33c4](https://github.com/cwaits6/justshipped/commit/6bc33c4d9a84ae4a8e720a6610a7961503e70083))
* **cli:** rehearse preview and ship locally and open a preview's bundle in the studio ([#244](https://github.com/cwaits6/justshipped/issues/244)) ([499e5b3](https://github.com/cwaits6/justshipped/commit/499e5b3dc5757c82dc627643fd10745da19085c3))
* **cli:** request changes from the CLI, approve a whole kit, and let the Site feed be approved ([#245](https://github.com/cwaits6/justshipped/issues/245)) ([f164b5b](https://github.com/cwaits6/justshipped/commit/f164b5bf023622e5812f722956103232d9f9526b))
* **cli:** show progress while the model works and add verbose output and a log file ([#246](https://github.com/cwaits6/justshipped/issues/246)) ([5a63d49](https://github.com/cwaits6/justshipped/commit/5a63d49e523248e0b5c169a99c655ab563c13812))
* **core:** carry a renamed item into every piece ([#239](https://github.com/cwaits6/justshipped/issues/239)) ([8a2f020](https://github.com/cwaits6/justshipped/commit/8a2f020b7015989f8889f9fa079cb1e09d2dabda))
* **core:** edit the diff limits in studio Settings and point the writer at user-visible text in a diff ([#261](https://github.com/cwaits6/justshipped/issues/261)) ([d671412](https://github.com/cwaits6/justshipped/commit/d67141237c8b92a217c69749ebb8f43885938eb1))
* **core:** estimate cost before a run and stop the dry run spending a full one ([#243](https://github.com/cwaits6/justshipped/issues/243)) ([0dfa177](https://github.com/cwaits6/justshipped/commit/0dfa17769fa2f7c22ec96ac82b0b56d27b080e92))
* **core:** give release images a public address through the Release or the site ([#240](https://github.com/cwaits6/justshipped/issues/240)) ([824e404](https://github.com/cwaits6/justshipped/commit/824e40414fa6ca09ad4e27bd2cbb474a7b60b797))
* **core:** handle every app in a monorepo from one config with an apps list ([#264](https://github.com/cwaits6/justshipped/issues/264)) ([75b6d04](https://github.com/cwaits6/justshipped/commit/75b6d04cdcfe58acc3f090b7bf7c2b0d65d6d4ba))
* **core:** keep shipped bundles on a branch or build the site from releases ([#235](https://github.com/cwaits6/justshipped/issues/235)) ([8391942](https://github.com/cwaits6/justshipped/commit/8391942d784630c055c221bcdaedef76360d77c0))
* **core:** keep unchanged pieces, retry only what fell back to rules, and rewrite one piece from the CLI ([#251](https://github.com/cwaits6/justshipped/issues/251)) ([a038866](https://github.com/cwaits6/justshipped/commit/a03886609c894e5a85e8df089e617e792375303c))
* **core:** lay out the merged Release body without repeating it and keep an asset until its replacement uploads ([#250](https://github.com/cwaits6/justshipped/issues/250)) ([43fd05c](https://github.com/cwaits6/justshipped/commit/43fd05c48948e6fabf3c85592221226d0fd034c1))
* **core:** let readers search and filter the changelog site ([#253](https://github.com/cwaits6/justshipped/issues/253)) ([31deb56](https://github.com/cwaits6/justshipped/commit/31deb56dabdf54fcda001271aff3b182ed7842f1))
* **core:** say when an edited file misses new changes, and optionally append them ([#232](https://github.com/cwaits6/justshipped/issues/232)) ([c80fd38](https://github.com/cwaits6/justshipped/commit/c80fd38321ec392e1f959141bdad27d07c68f8b4))
* **core:** show what was left out and what is unsure in the preview ([#238](https://github.com/cwaits6/justshipped/issues/238)) ([5be2062](https://github.com/cwaits6/justshipped/commit/5be2062e1ac78b11af491713618d5b645eb28cc4))
* **core:** work out the next version for a preview and nest covered changes in its table ([#254](https://github.com/cwaits6/justshipped/issues/254)) ([add17e1](https://github.com/cwaits6/justshipped/commit/add17e1ab2d08252e37999a643a6fc71fe635b39))
* **studio:** start a release and add targets in the studio, and move changes and edit images from the CLI ([#256](https://github.com/cwaits6/justshipped/issues/256)) ([5ab0674](https://github.com/cwaits6/justshipped/commit/5ab067416d728c275cc2f7694e01303d2e932ed9))
* **targets:** keep a rolling changelog file in a docs site and write store text into fastlane folders ([#255](https://github.com/cwaits6/justshipped/issues/255)) ([d0ff435](https://github.com/cwaits6/justshipped/commit/d0ff4354db3bc65c8229d20d091bc68394999a63))
* **targets:** write alt text and threads, link each draft, and read engagement from two more services ([#257](https://github.com/cwaits6/justshipped/issues/257)) ([75a8c75](https://github.com/cwaits6/justshipped/commit/75a8c758638af14d37d55e795cff66ee8c6c7ce9))
* **video:** mix a voice plugin's voice-over into clips ([#262](https://github.com/cwaits6/justshipped/issues/262)) ([d37a64f](https://github.com/cwaits6/justshipped/commit/d37a64fdd67eccdd1413ca79d03288c9a7ff3a7d))
* **voice-kokoro:** add a first-party voice plugin for a self-hosted Kokoro server ([#263](https://github.com/cwaits6/justshipped/issues/263)) ([97ee0ec](https://github.com/cwaits6/justshipped/commit/97ee0ec438b50607f9e36921734670d8412abb2f))
* **widget:** filter What's new by role ([#266](https://github.com/cwaits6/justshipped/issues/266)) ([213bb3c](https://github.com/cwaits6/justshipped/commit/213bb3c0e6ab7c70b8dd1f98d404972ff2edb617))


### Bug Fixes

* **cli:** flag approvals that cannot reach CI and a model CLI that is not ready ([#234](https://github.com/cwaits6/justshipped/issues/234)) ([b119def](https://github.com/cwaits6/justshipped/commit/b119defd1fcbab0a71081b208e0c95c09940d074))
* **cli:** make doctor catch silent CI and target set-up failures ([#227](https://github.com/cwaits6/justshipped/issues/227)) ([b42f7e4](https://github.com/cwaits6/justshipped/commit/b42f7e49879a6f274faea0737fb30eae575695f5))
* **cli:** show real plugin versions, date roundups by release, and fix four small setup and voice gaps ([#249](https://github.com/cwaits6/justshipped/issues/249)) ([801ac84](https://github.com/cwaits6/justshipped/commit/801ac84d33d5aca8c0d399325673d3e39f4f39a6))
* **cli:** tidy what init writes and explain target config errors ([#241](https://github.com/cwaits6/justshipped/issues/241)) ([15311d4](https://github.com/cwaits6/justshipped/commit/15311d4392511475fd0b6f7972f28125ade13612))
* **core:** cut false alarms from the claim check and remember accepted sentences ([#233](https://github.com/cwaits6/justshipped/issues/233)) ([694e365](https://github.com/cwaits6/justshipped/commit/694e36536bf58d9fc5e86a3d06950bb3a19a8488))
* **core:** fail the run when a configured model produces nothing ([#228](https://github.com/cwaits6/justshipped/issues/228)) ([10f3b67](https://github.com/cwaits6/justshipped/commit/10f3b676716339f807a933bf9bbb08bc25e4f5b8))
* **core:** keep pull request numbers, junk commits and reverted changes out of rules-only notes ([#230](https://github.com/cwaits6/justshipped/issues/230)) ([1b7314d](https://github.com/cwaits6/justshipped/commit/1b7314dd5aa70767284b049980f1ba379fe2cff9))
* **core:** name the last tag and the commands to run when the version is unknown ([#226](https://github.com/cwaits6/justshipped/issues/226)) ([5bd2ab6](https://github.com/cwaits6/justshipped/commit/5bd2ab6139501af16e1697def5a1a7072a01c5e2))
* **studio:** read config changes at once, show one state per card, and preview a rewrite before it is kept ([#248](https://github.com/cwaits6/justshipped/issues/248)) ([3369b05](https://github.com/cwaits6/justshipped/commit/3369b050429e127c21b345f37e434c23020ce9b6))
* **target-postiz:** rewrite a thread draft's later posts on a re-run ([#265](https://github.com/cwaits6/justshipped/issues/265)) ([7665600](https://github.com/cwaits6/justshipped/commit/76656008b77915931b973d01c83eacb2452e2539))

## [0.3.0](https://github.com/cwaits6/justshipped/compare/0.2.1...0.3.0) (2026-12-10)


### Features

* **cli:** a changelog feed for support bots and coding agents ([#213](https://github.com/cwaits6/justshipped/issues/213)) ([2619651](https://github.com/cwaits6/justshipped/commit/2619651fce7a3ba147d5abc32fd19acedd2b5c76))
* **cli:** add a launch-readiness check before a release ships ([#210](https://github.com/cwaits6/justshipped/issues/210)) ([266a8d1](https://github.com/cwaits6/justshipped/commit/266a8d19022961e6a972f3ccf85d1563a50c51ea)), closes [#198](https://github.com/cwaits6/justshipped/issues/198)
* **core:** a personal What's new, filtered by what each person uses ([#209](https://github.com/cwaits6/justshipped/issues/209)) ([9a1273b](https://github.com/cwaits6/justshipped/commit/9a1273b1291bf34d247ef6ca6c568cf74d079589)), closes [#199](https://github.com/cwaits6/justshipped/issues/199)
* **core:** draft docs updates for a release as a pull request ([#211](https://github.com/cwaits6/justshipped/issues/211)) ([e337671](https://github.com/cwaits6/justshipped/commit/e337671a0f45c32aada1bc2af402df2b95303309))
* **core:** draft notes for the people who asked for a change ([#215](https://github.com/cwaits6/justshipped/issues/215)) ([24dce00](https://github.com/cwaits6/justshipped/commit/24dce0044fdef9bcdeb634a056721ae360eaabc2))
* **core:** learn from adoption and engagement to rank the next release ([#216](https://github.com/cwaits6/justshipped/issues/216)) ([f210114](https://github.com/cwaits6/justshipped/commit/f210114e08020f8d1232570896f8e7070f203cfa))
* **core:** write Product Hunt, Hacker News and Reddit launch copy ([#212](https://github.com/cwaits6/justshipped/issues/212)) ([afe9388](https://github.com/cwaits6/justshipped/commit/afe9388f8a6d9cee5b8d55e70c7b1eb09ca1534a))
* **renderer-playwright:** record each top feature in the running app for clips ([#214](https://github.com/cwaits6/justshipped/issues/214)) ([997e4b7](https://github.com/cwaits6/justshipped/commit/997e4b7a301f9bd795167c2c3de00f6c7d8ad1a9))
* show feature screenshots on cards and refresh the README and site ([#223](https://github.com/cwaits6/justshipped/issues/223)) ([c753d3c](https://github.com/cwaits6/justshipped/commit/c753d3cb499eb6f78c669a44f8f569e360b4db05))


### Bug Fixes

* close M13 follow-up gaps before 0.3.0 ([#222](https://github.com/cwaits6/justshipped/issues/222)) ([dd9f96c](https://github.com/cwaits6/justshipped/commit/dd9f96c9968b3300d4a3943e154d845b7702296d))
* **core:** send diffs to classify and group when model.send_diffs is on ([#208](https://github.com/cwaits6/justshipped/issues/208)) ([c035497](https://github.com/cwaits6/justshipped/commit/c0354979e3aea4c4d330864a8591be51943d5108))
* **renderer-satori:** draw wordmark logos at their width and pick the version that shows on the background ([#173](https://github.com/cwaits6/justshipped/issues/173)) ([d513bd0](https://github.com/cwaits6/justshipped/commit/d513bd0264f9e711f52df41bee54f009178a34f4))
* **video-ffmpeg:** zoom smoothly instead of shaking on whole pixels ([#197](https://github.com/cwaits6/justshipped/issues/197)) ([a50f7a6](https://github.com/cwaits6/justshipped/commit/a50f7a6260831abf8f6fbedc18b6ce431fe996db))

## [0.2.1](https://github.com/cwaits6/justshipped/compare/0.2.0...0.2.1) (2026-12-07)


### Bug Fixes

* **action:** verify the executable against checksums pinned with the action ([#185](https://github.com/cwaits6/justshipped/issues/185)) ([18437c9](https://github.com/cwaits6/justshipped/commit/18437c9e8f510c6bf2dce2e98f4c16b334889e35))
* **core:** apply the approval gate by plugin, not target id, and to roundup overrides ([#183](https://github.com/cwaits6/justshipped/issues/183)) ([e6e46e2](https://github.com/cwaits6/justshipped/commit/e6e46e29db33de57bc6de74bac8f98c1c06b9ecc))
* **core:** linear trailing trims and mention-safe chat copy ([#187](https://github.com/cwaits6/justshipped/issues/187)) ([e8033f0](https://github.com/cwaits6/justshipped/commit/e8033f0f8df5eb6125c4c37fb52e971ea77424cb))
* **model-agent-cli:** refuse a claude-code result that used tools ([#188](https://github.com/cwaits6/justshipped/issues/188)) ([2a1431f](https://github.com/cwaits6/justshipped/commit/2a1431ff53b9f6a8d8ccf4ac0863efd48a1ab355))
* **renderer-satori:** fit clip text to the frame instead of cutting it off ([#195](https://github.com/cwaits6/justshipped/issues/195)) ([f593b57](https://github.com/cwaits6/justshipped/commit/f593b57c0b5308d6515be072491f69174efe08e2))
* **studio-server:** keep the voice profile to a Markdown file ([#192](https://github.com/cwaits6/justshipped/issues/192)) ([f4fc6b3](https://github.com/cwaits6/justshipped/commit/f4fc6b3872624923dd37e82ba257386357c32ac2))
* **studio-server:** refuse config changes that add or change commands ([#191](https://github.com/cwaits6/justshipped/issues/191)) ([ab91507](https://github.com/cwaits6/justshipped/commit/ab9150751bd9ecd0726679aa7b9949924d6b55ca))
* **studio:** require a session token for the studio API ([#184](https://github.com/cwaits6/justshipped/issues/184)) ([03fedc7](https://github.com/cwaits6/justshipped/commit/03fedc724816054eaae78c0684534d786c1100c3))
* **target-pull-request:** leave hidden changes out of the body and only reuse its own branch ([#186](https://github.com/cwaits6/justshipped/issues/186)) ([6cbd647](https://github.com/cwaits6/justshipped/commit/6cbd647308c3ba1e0d5ba8abe2c51ecf9008179d))
* **target-pull-request:** reuse a branch only at the commit it recorded ([#194](https://github.com/cwaits6/justshipped/issues/194)) ([c928fa4](https://github.com/cwaits6/justshipped/commit/c928fa45179055ba8151bd443ba6a791a89a68bc))
* **targets:** refuse dangling links, keep scheduled posts, neutralize shortcodes ([#189](https://github.com/cwaits6/justshipped/issues/189)) ([0f445fa](https://github.com/cwaits6/justshipped/commit/0f445fa56dfda7fa23ad3b0abe204f8bf10f4609))
* tighten the tool-use check, WordPress titles and roundup override paths ([#193](https://github.com/cwaits6/justshipped/issues/193)) ([bee5325](https://github.com/cwaits6/justshipped/commit/bee53254ca90904c241511bc3b322cb76f5d9386))

## [0.2.0](https://github.com/cwaits6/justshipped/compare/0.1.0...0.2.0) (2026-12-05)


### Features

* **cli:** agent skill for Claude Code and Codex ([#141](https://github.com/cwaits6/justshipped/issues/141)) ([b60e12c](https://github.com/cwaits6/justshipped/commit/b60e12c933f4af9527370f6070a22d99280a02ac))
* **cli:** justshipped mcp, a local MCP server for coding agents ([#137](https://github.com/cwaits6/justshipped/issues/137)) ([3ac8bd9](https://github.com/cwaits6/justshipped/commit/3ac8bd91a7d98eb0c79b7ae5f6a97158de7bdc89))
* **cli:** static changelog site and in-app What's new widget ([#155](https://github.com/cwaits6/justshipped/issues/155)) ([5a3b2fb](https://github.com/cwaits6/justshipped/commit/5a3b2fb798fa4900437353ecbddc2baa6a8f3f60))
* **core:** carry picture backdrops on the bundle branch ([#136](https://github.com/cwaits6/justshipped/issues/136)) ([1023167](https://github.com/cwaits6/justshipped/commit/1023167ec17461fd03a4949069566151ee748c0e))
* **core:** flag sentences no change supports ([#148](https://github.com/cwaits6/justshipped/issues/148)) ([711db17](https://github.com/cwaits6/justshipped/commit/711db1784cb78fc17ce8bd72ced90eb6bb4dc742))
* **core:** learn the owner's voice from their edits ([#139](https://github.com/cwaits6/justshipped/issues/139)) ([d7c956e](https://github.com/cwaits6/justshipped/commit/d7c956e6b350766125efbb47aadad4ff95c6e4b5))
* **core:** monthly and quarterly roundups ([#144](https://github.com/cwaits6/justshipped/issues/144)) ([9af8b81](https://github.com/cwaits6/justshipped/commit/9af8b817914ba15654117b6f3dbe8dc4d86f0484)), closes [#109](https://github.com/cwaits6/justshipped/issues/109)
* **core:** outputs per language ([#147](https://github.com/cwaits6/justshipped/issues/147)) ([9b23628](https://github.com/cwaits6/justshipped/commit/9b23628116e6c9dc6268e07b5b4f0afe5c88921d))
* **core:** render command and picture backdrops for roundups ([#162](https://github.com/cwaits6/justshipped/issues/162)) ([740e866](https://github.com/cwaits6/justshipped/commit/740e866e10d96c790e6b4f6ad104b364833e51b0))
* **core:** Slack and Discord announcement copy ([#159](https://github.com/cwaits6/justshipped/issues/159)) ([2505b32](https://github.com/cwaits6/justshipped/commit/2505b32f3885636025f16dc3323d8a9f091d6534)), closes [#122](https://github.com/cwaits6/justshipped/issues/122)
* **core:** versions for each audience ([#149](https://github.com/cwaits6/justshipped/issues/149)) ([fb41b21](https://github.com/cwaits6/justshipped/commit/fb41b21bd143186e0a6177adb0d78867bcadd512))
* **sdk:** read post engagement back from scheduler targets ([#168](https://github.com/cwaits6/justshipped/issues/168)) ([0ffa70b](https://github.com/cwaits6/justshipped/commit/0ffa70bde0845f02c9d6189f2c1d90ad844271e7))
* **source-posthog:** feature usage to rank items ([#164](https://github.com/cwaits6/justshipped/issues/164)) ([1f30c48](https://github.com/cwaits6/justshipped/commit/1f30c4828db1fe49534dbb1bb4b947d663248fd3))
* **source-sentry:** error and crash impact for fixes ([#161](https://github.com/cwaits6/justshipped/issues/161)) ([6b75f37](https://github.com/cwaits6/justshipped/commit/6b75f3770165aadcdab39616d29f5a963770f23c)), closes [#126](https://github.com/cwaits6/justshipped/issues/126)
* **sources:** resolve tickets from Jira, Shortcut and GitHub Issues ([#158](https://github.com/cwaits6/justshipped/issues/158)) ([c5b1b75](https://github.com/cwaits6/justshipped/commit/c5b1b75ea122fe865fd712559618dca05ddaaf8a))
* **studio-server:** make "Regenerate all" remake images too ([#135](https://github.com/cwaits6/justshipped/issues/135)) ([4c7c43d](https://github.com/cwaits6/justshipped/commit/4c7c43d2074dc6b52df922f4fee2ba17ee3ccd93))
* **studio-server:** per-piece comments and approvals stored in the bundle ([#165](https://github.com/cwaits6/justshipped/issues/165)) ([b14a0ab](https://github.com/cwaits6/justshipped/commit/b14a0ab1f6b9c28cfcc14805e091ed4b9a8c89cf))
* **studio-ui:** show roundups in the studio ([#151](https://github.com/cwaits6/justshipped/issues/151)) ([2c82c24](https://github.com/cwaits6/justshipped/commit/2c82c24b64330a8855a512e10e7cc8036657e0ec)), closes [#145](https://github.com/cwaits6/justshipped/issues/145)
* **studio-ui:** visual template editor ([#166](https://github.com/cwaits6/justshipped/issues/166)) ([e4c9e8e](https://github.com/cwaits6/justshipped/commit/e4c9e8e3ff7440bb0dafee118891c5eceb5d8831))
* **target-app-store:** set What's New on the editable App Store version ([#138](https://github.com/cwaits6/justshipped/issues/138)) ([b8e393c](https://github.com/cwaits6/justshipped/commit/b8e393c182b4a9ac900b6e36d281b6c3b9a0b131))
* **target-devto:** article drafts on dev.to ([#153](https://github.com/cwaits6/justshipped/issues/153)) ([929e99e](https://github.com/cwaits6/justshipped/commit/929e99eeab1a0913482e0aa7f7504487dd9aedeb))
* **target-ghost:** blog post drafts in Ghost ([#150](https://github.com/cwaits6/justshipped/issues/150)) ([7532edc](https://github.com/cwaits6/justshipped/commit/7532edc1d05a26b9e52fdc825ad699fb9d74910f))
* **target-hashnode:** post drafts on Hashnode ([#156](https://github.com/cwaits6/justshipped/issues/156)) ([e2bfc3f](https://github.com/cwaits6/justshipped/commit/e2bfc3f9ecda14bc469bb0d106920ea264e72ef5))
* **target-play:** set release notes on a Google Play draft release ([#142](https://github.com/cwaits6/justshipped/issues/142)) ([2714719](https://github.com/cwaits6/justshipped/commit/27147193907532d7a1af2d4c1c16fc7c64cb08c8))
* **target-wordpress:** blog post drafts in WordPress ([#154](https://github.com/cwaits6/justshipped/issues/154)) ([af6c897](https://github.com/cwaits6/justshipped/commit/af6c897f42e9635d7a89e1b1403f7e7a157ae765)), closes [#119](https://github.com/cwaits6/justshipped/issues/119)
* **targets:** newsletter drafts in Resend, Loops and Mailchimp ([#157](https://github.com/cwaits6/justshipped/issues/157)) ([f8b9854](https://github.com/cwaits6/justshipped/commit/f8b9854d4f18eb42bcfab5428b88fc030ad1db77)), closes [#123](https://github.com/cwaits6/justshipped/issues/123)
* **video-ffmpeg:** short clips from release images and screenshots ([#146](https://github.com/cwaits6/justshipped/issues/146)) ([d050b64](https://github.com/cwaits6/justshipped/commit/d050b64600da786336602d9d4d65784924b39262))


### Bug Fixes

* **cli:** keep the justshipped bin when publishing to npm ([#100](https://github.com/cwaits6/justshipped/issues/100)) ([61cfcc4](https://github.com/cwaits6/justshipped/commit/61cfcc4c4c38c3b5c2f8800261804180860430d6))
* **core:** check bundle paths for symlinks without comparing realpaths ([#167](https://github.com/cwaits6/justshipped/issues/167)) ([8a6e4a2](https://github.com/cwaits6/justshipped/commit/8a6e4a27b7af9515a1284c415afed7c29d6468b8))
* **core:** thank each person once and keep the fixed lines under Fixed ([#132](https://github.com/cwaits6/justshipped/issues/132)) ([981f386](https://github.com/cwaits6/justshipped/commit/981f3864526286a2a290d1e4ffa121ae75816087))
* **model-agent-cli:** keep the user's global Codex AGENTS.md out of codex runs ([#134](https://github.com/cwaits6/justshipped/issues/134)) ([de758b1](https://github.com/cwaits6/justshipped/commit/de758b148f5e9c4ec90ee964796ef892302da47b))
* **scripts:** drop the moving-reference comments when pinning the action ([#102](https://github.com/cwaits6/justshipped/issues/102)) ([3b7f1d2](https://github.com/cwaits6/justshipped/commit/3b7f1d221c7440ec4447228d89f3b9fc429a6658))

## 0.1.0 (2026-12-04)


### Features

* AI-directed image variations to pick from and edit ([#96](https://github.com/cwaits6/justshipped/issues/96)) ([ebc4158](https://github.com/cwaits6/justshipped/commit/ebc4158bb08d2867e2d7eb9cf7f7cebebbf7dc12))
* choose the platforms you make, with images sized for each ([#94](https://github.com/cwaits6/justshipped/issues/94)) ([1b311b8](https://github.com/cwaits6/justshipped/commit/1b311b80b93d8f26dea16d1246b2a1e9e48e60f2))
* **cli:** AI generate with every text output ([#72](https://github.com/cwaits6/justshipped/issues/72)) ([487cb13](https://github.com/cwaits6/justshipped/commit/487cb13aa2fd8a22fdc09c0cb4dd22fac8e2bf7f))
* **cli:** init, doctor, and plugins commands ([#79](https://github.com/cwaits6/justshipped/issues/79)) ([e3baab6](https://github.com/cwaits6/justshipped/commit/e3baab62723345721eed209c42a033d1fd6291cf))
* **cli:** load every source and target from config, publish everywhere ([#77](https://github.com/cwaits6/justshipped/issues/77)) ([e1238b9](https://github.com/cwaits6/justshipped/commit/e1238b9f6b9474ebfa9019d87565937d2af7b747))
* **cli:** preview and ship commands, example workflows, and dogfooding ([#75](https://github.com/cwaits6/justshipped/issues/75)) ([c4bdefc](https://github.com/cwaits6/justshipped/commit/c4bdefc603b170819544d0f5462ecaf0a8673907))
* **cli:** rules-only generate command ([#16](https://github.com/cwaits6/justshipped/issues/16)) ([f32e98d](https://github.com/cwaits6/justshipped/commit/f32e98d564dde8ceb9ab7dd29fd8103a5bc80dce))
* **cli:** visuals stage, render and studio commands, embedded assets ([#80](https://github.com/cwaits6/justshipped/issues/80)) ([5f3ac52](https://github.com/cwaits6/justshipped/commit/5f3ac52654b8eb6f96918b9668637a25f8bf70d6))
* **core:** AI classification and grouping ([#59](https://github.com/cwaits6/justshipped/issues/59)) ([e66140a](https://github.com/cwaits6/justshipped/commit/e66140a9c06adafc0a8adde248bde3daaa97440a))
* **core:** budgeted model calls, prompt data blocks, and the fake model ([#55](https://github.com/cwaits6/justshipped/issues/55)) ([b46b806](https://github.com/cwaits6/justshipped/commit/b46b8061b3bf66d8baed954e54d848d506048d8b))
* **core:** classify changes by rules with security and embargo handling ([#9](https://github.com/cwaits6/justshipped/issues/9)) ([e1be8be](https://github.com/cwaits6/justshipped/commit/e1be8bef1ce691644d24fe758ec35d3814897840))
* **core:** deterministic text checker ([#50](https://github.com/cwaits6/justshipped/issues/50)) ([e3b6ad0](https://github.com/cwaits6/justshipped/commit/e3b6ad0f436adebf8b8169903272d8e8194c890a))
* **core:** load config with zero-config inference ([#11](https://github.com/cwaits6/justshipped/issues/11)) ([7909fbb](https://github.com/cwaits6/justshipped/commit/7909fbbc80e14186f97a4e7b853aa93d120ec616))
* **core:** read and write release bundles with edit detection and path safety ([#10](https://github.com/cwaits6/justshipped/issues/10)) ([5273060](https://github.com/cwaits6/justshipped/commit/5273060c4cdd92aa33dfd85f435c952851335351))
* **core:** release-PR detection, bundle branch, and preview comment ([#51](https://github.com/cwaits6/justshipped/issues/51)) ([8b54776](https://github.com/cwaits6/justshipped/commit/8b5477611bfa390dd236f16f3ee543d0cf7f6de7))
* **core:** resolve release ranges and versions for every tag and release shape ([#14](https://github.com/cwaits6/justshipped/issues/14)) ([9f01742](https://github.com/cwaits6/justshipped/commit/9f017421ae0c976ad3dc755363d8a4413e6e4889))
* **core:** retry ctx.fetch on 429 and 503, honoring Retry-After ([#83](https://github.com/cwaits6/justshipped/issues/83)) ([ca86710](https://github.com/cwaits6/justshipped/commit/ca86710e287da04c25e7c063b152e2f19938ae1a))
* **core:** rules-only renderers for store text, feed, email, credits, and social ([#56](https://github.com/cwaits6/justshipped/issues/56)) ([733f849](https://github.com/cwaits6/justshipped/commit/733f849b8c6ddcd8b6813d2d59e9bf5212475c48))
* **core:** write stage with voice, checker, and rewrite loop ([#62](https://github.com/cwaits6/justshipped/issues/62)) ([a3cfcb8](https://github.com/cwaits6/justshipped/commit/a3cfcb80dfd02e44e751c87da54e4f79ede115da))
* **eval:** pinned eval set and LLM-judge script ([#76](https://github.com/cwaits6/justshipped/issues/76)) ([a3fcf59](https://github.com/cwaits6/justshipped/commit/a3fcf59a715f65ef0cb53d40dde40c8d2973b069))
* find the app's brand in its repository ([#95](https://github.com/cwaits6/justshipped/issues/95)) ([fa78916](https://github.com/cwaits6/justshipped/commit/fa7891661e5b31b57bb5923199f9adcbd7e3c01d))
* **gitea:** Gitea and Forgejo pull request source and Release target ([#73](https://github.com/cwaits6/justshipped/issues/73)) ([a22e58f](https://github.com/cwaits6/justshipped/commit/a22e58fce13ead98ef419edb88302f1ce3a00181))
* **gitlab:** merge request source and GitLab Release target ([#70](https://github.com/cwaits6/justshipped/issues/70)) ([500ceb2](https://github.com/cwaits6/justshipped/commit/500ceb2bd93a0f70329268afc3e0f57d56880257))
* **model-agent-cli:** local agent CLI model provider ([#48](https://github.com/cwaits6/justshipped/issues/48)) ([e7cfae9](https://github.com/cwaits6/justshipped/commit/e7cfae9d8018337b989f86f88cda5e67bcb30d80))
* **model-agent-cli:** run the Codex CLI on a ChatGPT plan ([#93](https://github.com/cwaits6/justshipped/issues/93)) ([f319f7d](https://github.com/cwaits6/justshipped/commit/f319f7d373cb140a94336748d79fc10d667b1513))
* **model-ai-sdk:** model plugin for every provider ([#57](https://github.com/cwaits6/justshipped/issues/57)) ([f1cd011](https://github.com/cwaits6/justshipped/commit/f1cd011823096397dccc720151e47f0613e6e974))
* optional picture backdrops from an image model ([#97](https://github.com/cwaits6/justshipped/issues/97)) ([507f59a](https://github.com/cwaits6/justshipped/commit/507f59abf9bf620bec56a724f00621debe1e8f20))
* **renderer-playwright:** optional screenshots of new features ([#81](https://github.com/cwaits6/justshipped/issues/81)) ([faeda43](https://github.com/cwaits6/justshipped/commit/faeda43434cd513be0419459fc440336871c854f))
* **renderer-satori:** template images with Satori and resvg ([#54](https://github.com/cwaits6/justshipped/issues/54)) ([18317e0](https://github.com/cwaits6/justshipped/commit/18317e07cb9ec2169373a4886e748087c6348b4e))
* **schedulers:** Buffer and Postiz draft targets ([#63](https://github.com/cwaits6/justshipped/issues/63)) ([a41275b](https://github.com/cwaits6/justshipped/commit/a41275b956aab3488347abdd8b79b93ae4617452))
* **schedulers:** Mixpost, Typefully, and Publer draft targets ([#64](https://github.com/cwaits6/justshipped/issues/64)) ([253424f](https://github.com/cwaits6/justshipped/commit/253424f9f44ff66f1fadc6e7cc24ceba895e9cf1))
* **source-git:** collect commits as changes ([dcf7a41](https://github.com/cwaits6/justshipped/commit/dcf7a414759554e854b428b895f2a49cc4da5bf4))
* **source-github:** collect merged pull requests and link them to commits ([#53](https://github.com/cwaits6/justshipped/issues/53)) ([ccb9141](https://github.com/cwaits6/justshipped/commit/ccb9141839cb67e13f5f6f7d405880eb20a21059))
* **source-linear:** resolve Linear tickets referenced by changes ([#61](https://github.com/cwaits6/justshipped/issues/61)) ([5e03fd7](https://github.com/cwaits6/justshipped/commit/5e03fd73271462f6cb83174a3b294d3fab5edb82))
* **studio-server:** studio API over bundle folders ([#74](https://github.com/cwaits6/justshipped/issues/74)) ([ce23e75](https://github.com/cwaits6/justshipped/commit/ce23e75f68eedbd9f55dff9ea2ad3f1ffeb67dbb))
* **studio-ui:** launch kit home with refine and review screens ([#90](https://github.com/cwaits6/justshipped/issues/90)) ([d001ffb](https://github.com/cwaits6/justshipped/commit/d001ffb2bbd3699881570c742f59b98384b6f600))
* **studio-ui:** studio screens for sorting, editing, and publishing ([#52](https://github.com/cwaits6/justshipped/issues/52)) ([11dc6db](https://github.com/cwaits6/justshipped/commit/11dc6dbc78734e8544bd8aee2111de0b7be9f3a6))
* **studio:** settings screen from plugin schemas ([#78](https://github.com/cwaits6/justshipped/issues/78)) ([804c77e](https://github.com/cwaits6/justshipped/commit/804c77e92e93b60fb152ecd9d6e84e96e5683ca4))
* **target-github-release:** write the Release body and attach the bundle zip ([#60](https://github.com/cwaits6/justshipped/issues/60)) ([cce63ff](https://github.com/cwaits6/justshipped/commit/cce63ffdeff6a9bc3002a352c358975d3d9a0ce6))
* **target-pull-request:** draft pull request target for GitHub, GitLab, and Gitea ([#65](https://github.com/cwaits6/justshipped/issues/65)) ([f147d89](https://github.com/cwaits6/justshipped/commit/f147d894e847541588a98bd0f5bd0e96cca066dd))
* **targets:** webhook, folder, zip, and exec plugins with a Python example ([#71](https://github.com/cwaits6/justshipped/issues/71)) ([84bb8c3](https://github.com/cwaits6/justshipped/commit/84bb8c392e28f0c4ad5e48522db91b0f9f908533))


### Bug Fixes

* **core:** add up preview counts and keep command names in AI text ([#85](https://github.com/cwaits6/justshipped/issues/85)) ([6c5af8d](https://github.com/cwaits6/justshipped/commit/6c5af8d32c2d96c808e8841d05b23795f7166541))
* **studio-ui:** keep sorting cards inside their columns ([#84](https://github.com/cwaits6/justshipped/issues/84)) ([45fd071](https://github.com/cwaits6/justshipped/commit/45fd0713567c9b2d52ca1217f29a59822c92d87d))
* **studio-ui:** show unlisted fixes with the small fixes they are covered by ([#91](https://github.com/cwaits6/justshipped/issues/91)) ([01fbc99](https://github.com/cwaits6/justshipped/commit/01fbc99a8eafa94e2fc9ff6b48fe0d4df93ae211))
