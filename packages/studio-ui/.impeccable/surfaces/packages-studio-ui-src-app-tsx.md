---
version: 1
slug: "packages-studio-ui-src-app-tsx"
primary_target: "packages/studio-ui/src/App.tsx"
related_targets: []
---

## Scope
Whole studio UI (packages/studio-ui). Mode: Operate. Users: solo developer first, marketing teammate equally; plain words only.

## Job
Right after cutting a release, see everything Just Shipped made for it, fix any one piece, then share as drafts or download. Reviewing what the release includes is a side door.

## Direction contract
THESIS: The studio is a launch kit, not a review board: the person's own branded content is the hero and the chrome stays quiet. It refuses the category default of a dark dev dashboard with tabs and a kanban board.
OWN-WORLD: Light warm-neutral canvas (#f6f5f1 family, one neutral ramp), dark ink left rail (#14161a) carrying the `> justshipped_` mark, deep mint #0a7f4a only for the primary action, selection and focus (mint #3ee08f on the rail). Onest for UI, JetBrains Mono only for version numbers and the logo. White cards with hairline borders and soft one-step depth; platform previews drawn faithfully inside cards; status chips (Ready, Edited, Needs a look) with dot + word.
STORY: The person sees their release as finished material in seconds, trusts that nothing is posted until they say so, refines any piece in one place, and shares or downloads.
FIRST VIEWPORT: Left rail (releases with status, Brand kit, Settings, "Runs on this computer" note). Header: "<App> <version> launch kit", made-from line, the "nothing is posted until you say so" status, Download all (.zip) and Share… on the right. A one-line "What's in this release" summary with a small proportion bar and Review →. Then the kit grid: one card per medium with its platform preview and Copy, Download, Refine.
FORM: Code-led from the approved clickable prototype (.impeccable/mocks/prototype/kit.html and refine.html, chosen after two direction rounds the owner set aside in favour of rethinking the product). seed: bd875d9d22b1a59c (the direction roll ran twice; the owner set both hands aside for the prototype)
SIGNATURE: Every piece is previewed inside its own platform's frame (feed post, gallery, store listing), so the kit reads as the launch itself.
FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance
