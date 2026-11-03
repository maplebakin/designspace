# Book reconstruction: text and picture interaction audit

Date: 2026-11-03. Baseline: `b11f8ae9`. Working tree was clean at audit start.

Scope: Document mode text editing, picture selection/drag/resize, wrapping,
reference scans, undo, page switching, save/reopen, and their ownership boundaries.
Application code, tests, and snapshot expectations were not changed. This report
and its fixture-based evidence are the only added repository files.

Repair follow-up: the findings below describe the audited baseline. See
[the subsequent repair and validation record](../implementation/document-book-interaction-repair.md)
for the implemented D01–D03 fixes and the related text-paint/drag handoffs.

## Assessment

**There are current, reproducible conflicts between these systems.** Three
problems are especially relevant to translating and reconstructing the book:

1. The live text editor can outgrow the frozen fragment that is allowed to paint
   it. Input continues while the caret and new text are clipped out of view.
2. Picture layout conversion can be followed by text focus reclaiming selection,
   removing the picture controls immediately after the conversion.
3. Converting between wrapped pictures and overlays discards their placement.

These findings do not justify replacing the whole editor. Stable picture IDs,
draft flushing, project-wide undo, reference ownership, and ordinary picture
selection have meaningful passing coverage in the current checkout. Stabilize
the three failing handoffs before adding features or restructuring large files.

No unrecoverable text loss was demonstrated. The hidden text remained in the
live document and became part of the composed page after reconciliation.

## Ownership map

| Concern | Current owner | Handoff that matters |
| --- | --- | --- |
| Live text and image nodes | Tiptap/ProseMirror | Serialized draft to document store |
| Visible columns and wrapping | `StructuredDocumentSpanLayout` | Frozen composed fragments to live editing viewport |
| Active text paint/caret | Native editor inside one clipped fragment viewport | Reconcile when text structure changes or editing ends |
| Picture selection | PM node selection plus shell projection and compatibility store IDs | Focus/blur callbacks, selection reconciliation, toolbar rendering |
| Wrapped picture geometry | Image node attributes plus derived layout | Transient drag/resize to committed PM transaction |
| Front/behind picture geometry | Page `overlayObjects` | Conversion to/from image nodes and shell selection |
| Reference scan | Page reference plus adjustment mode | Exclusive pointer ownership during adjustment |
| Save/reopen | Document store and shared lifecycle authority | Flush live drafts before persistence/navigation |
| Undo | Project-wide document history | Flush pending text before replay; sync live editors afterward |

## Confirmed findings

### D01 — P1: ordinary typing can leave the visible editing surface

**Reproduced with both normal keystrokes and a single text insertion in Chromium.**

Reproduction:

1. Import `createHistoricalBookFixtureProject()` as a portable JSON project.
2. On page 49, click the start of the first visible body paragraph.
3. Type `Added text for the translation. ` eight times, then
   `AUDIT_END_MARKER` (272 characters total).
4. Keep focus in the body. Inspect the native selection and active viewport.

The active fragment retained its original 167.29 × 105.66 client-pixel viewport.
Its right edge was x=854.67, while the native caret reached x=965.84, more than
111 pixels outside that clipping rectangle. The source contained the marker;
the frozen composed page did not. Normal typing and single-insertion probes
produced the same failure. A longer 1,296-character insertion also reproduced it.
Enter and blur triggered subsequent composition and revealed the authored text.

**Conflict:** live PM content grows while the compositor intentionally remains
frozen. The viewport synchronizer continues using the old fragment width and
height. The source remains a fixed-height CSS column container, so overflow can
continue into implicit columns outside the one visible viewport. Mapping the
new text positions correctly does not make those positions visible.

Source:

- `src/document/components/FlowEditor.tsx:660–671`: defer composition while editing.
- `src/document/components/StructuredDocumentSpanLayout.tsx:3112–3116`,
  `3165–3166`, `3191`: frozen fragment dimensions and hidden overflow.
- `src/document/styles/document-page.css:1470–1513`, `1801–1814`: clipped
  viewport, single-column editing, and fixed-height PM flow.

**Repair goal:** explicitly handle active-fragment exhaustion. Keep the caret
and inserted text visible while transferring or recomposing the affected
fragment. Preserve the performance protection against full-page composition on
every keystroke. Merely removing clipping would expose competing text paint.

**Required acceptance:** grow and replace a paragraph beyond its original
fragment with normal typing and paste; cross a column/image exclusion; verify
caret visibility, no duplicate text, save/reopen, and undo. Include the actual
native desktop renderer before calling the book workflow accepted.

Evidence: [typing measurements](../../artifacts/audits/2026-11-03-document-interactions/typing-measurements.txt)
and [screen capture](../../artifacts/audits/2026-11-03-document-interactions/typing-clipped.png).

### D02 — P1: text focus takes ownership back after picture conversion

**Reproduced by the existing browser test and an independent UI probe.**

Select a wrapped image and change its layout to `front`. The overlay is created,
but after the transition settles the shell projects `text`, the interaction
mode is `text-editing`, and both selected image IDs are null. The image layout
control count becomes zero. Clicking the resulting overlay restores its
selection and controls. The reverse conversion also finished without picture
selection in the independent probe.

The existing test
`e2e/document-span-transform-preservation.spec.ts:216` fails waiting for
`document-image-wrap` after the first conversion. It failed in the initial run
and again in a one-worker rerun. This is an actual blocked interaction, not
only an outdated test expectation.

**Conflict:** conversion focuses/modifies PM and then establishes an overlay
owner. Text focus/blur and selection callbacks can still clear that newer owner.
`setTextSelectionRegion` guards the interaction-mode release on blur but its
projection update unconditionally clears image/group/overlay fields. Conversion
also explicitly requests editor focus, including an asynchronous focus path.

Source:

- `src/document/components/DocumentEditorShell.tsx:899–918`: text ownership setter.
- Same file, `2917–2961`: flow-to-overlay focus/delete/create/select sequence.
- Same file, `3164`: editor focus following overlay-to-span insertion.
- Same file, `4460–4478`, `4524–4542`: editor focus/blur projections.

The exact callback scheduling can differ across renderers. The observed final
state and control disappearance are confirmed; not every possible scheduling
interleaving was instrumented.

**Repair goal:** make conversion a single selection/ownership transition and
scope focus/blur releases to the owner they are releasing. A late text callback
must not erase a more recent picture selection. Preserve selection in both
directions without requiring a second click.

### D03 — P1: layout-mode conversion resets an already positioned picture

**Reproduced on the historical fixture, independently of D02.**

On page 49, select its lower-right spanning image and change to `front`. After
reselecting the overlay to work around D02, change it back to `span-2`.

| Authored attribute | Before round trip | After round trip |
| --- | --- | --- |
| Image ID | `historical-image-49` | Same |
| Span start column | 2 | 1 |
| Body-relative Y | 565 | 140 |
| Width × height | 410 × 268 | Same |

The intermediate overlay was created at page x=93.12, y=192.8. Its original
position was replaced by default placement. The return path fixes the start
column at 1 and does not convert the overlay's X coordinate into a custom span
offset. This explains a real picture jump without requiring a save failure.

**Conflict:** two picture representations use different coordinate spaces, but
conversion constructs a newly placed picture rather than translating its
existing visible frame between those spaces.

Source:

- `src/document/components/DocumentEditorShell.tsx:2934–2935`: default overlay X/Y.
- Same file, `3141–3149`: fixed start column, Y-only return conversion, no X mapping.

**Repair goal:** capture the current rendered frame in page coordinates and
convert it through the shared page/body/span geometry helpers. Preserve the
frame across layout changes except for an explicit fit/clamp requirement.
Assert position as well as size, crop, asset, and caption in round-trip tests.

D02/D03 evidence: [layout conversion measurements](../../artifacts/audits/2026-11-03-document-interactions/layout-conversion-measurements.txt).

## Capability and verification gaps

### D04 — Product constraint: body text cannot be dragged like a photograph

Document pages own title and body stories, columns, breaks, spacing, and image
overlays. They do not own freely positioned text frames. See
`src/document/types/documentProject.ts:429–446` and the page/editor components.
Moving body text means editing its sequence or flow controls, not dragging a
text box to arbitrary page coordinates. Text also does not automatically flow
between document pages. These are capability constraints, not demonstrated
selection defects. They matter if the intended book workflow expects movable
text blocks like desktop publishing software.

### D05 — P2: relevant acceptance tests stop before exercising their full workflow

Across 51 distinct existing browser tests, 46 passed and five failed:

| Test | Result / interpretation |
| --- | --- |
| Overlay-to-span conversion | Confirmed D02 control disappearance |
| Photo transform alignment | Stops at expected zoom 101%, actual 102%; later resize/group/reopen assertions did not run |
| Active fragment visibility | Stops at screenshot: expected 168×181, actual 168×183 |
| Historical four-page export/crops | Stops at page-49 screenshot: expected 618×798, actual 620×802 |
| Historical active drop-cap | Stops at screenshot: expected 618×798, actual 620×802 |

The first three failures were repeated with one worker and reproduced. The
historical snapshot failures were observed once in the additional layout run.
Screenshot and exact-zoom failures require diagnosis; they do not by themselves
prove broken image geometry. No baseline, assertion, or tolerance was changed.
They do prevent a complete positive claim for those scenarios.

The current CI **does have** a browser smoke job. Its explicit test list in
`.github/workflows/ci.yml:69–70` excludes the focused selection, text hit-testing,
conversion, and historical-book suites used here. The old claim that CI has no
browser tests is stale. Extend the smoke gate with focused book interactions
after making those acceptance tests deterministic and resolving their failures.

## Validation performed

- Seven focused Vitest suites: **99/99 passed** (selection projection, live
  text state, document history, overlay interaction, positioned images, store,
  and image-group geometry).
- First browser batch: **28/31 passed** (structured text hit testing, secondary
  photo selection, image drag, transform alignment/preservation, autosave,
  and undo chronology).
- Additional page-space and historical-book batch: **18/20 passed**.
- Three failed tests from the first batch: **0/3 passed** on a one-worker rerun;
  these are repeats, not three more distinct failures.
- Independent, disposable-browser UI probes reproduced D01, D02, and D03.
  D01 was checked on the unmodified historical fixture with both normal typing
  and single-insertion input, plus a separate longer-content stress case.
- `git diff --check` passed before the report was added; final report checked too.

Passing checks include ordinary picture A/B selection, stable-ID targeting
after text insertion, picture selection after save/reopen, multi-picture drag
preview/one commit, fixed picture placement through title changes and reopen,
async reference import page ownership, exclusive reference pointer adjustment,
text/photo/reference save/reopen, autosave draft flushing, page navigation,
and project-wide mixed text/image/reference undo.

All runtime evidence is **Chromium on Linux with isolated test projects**.
Tauri-target export branches exercised in Chromium are not native WebKitGTK
acceptance. The user's saved project/database was not opened or modified.
No full-repository build, entire test suite, or physical print check was run.

## Recommended repair order

1. D01: keep real translation edits and their caret visible past fragment bounds.
2. D02: make picture conversion and focus transitions retain their intended owner.
3. D03: preserve page-space placement across picture layout modes.
4. Resolve the interrupted acceptance checks and add the focused book workflow
   to CI. Do not refresh screenshots merely to make the run green.
5. Validate one real translated page with text, two pictures, captions, edit →
   move → undo → save → close → reopen → export on the target desktop app.
6. Decide whether freely movable text frames are needed for this book after
   the existing flow editor is dependable.
