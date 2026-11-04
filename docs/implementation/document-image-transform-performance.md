# Image movement and resizing performance

Date: 2026-11-03. Baseline: `91940e44` plus the pending native-close permission fix.

## Measured problem

A dense historical-book fixture reproduced a major resize bottleneck. Twelve
pointer steps caused 24 structured-layout builds in development mode, including
about 508 ms of text-layout work. Dragging an already positioned image already
kept that model frozen; resizing rebuilt it through React preview overrides.

The input-to-preview sampling loop measured a median of 88 ms before and 34 ms
after the change in single-worker Chromium runs. These values include browser
automation and animation-frame waits; they are not native pointer-event latency
or a universal frame-rate guarantee. The durable improvement is **24 → 0 layout
builds and 508 → 0 ms of structured text-layout work during that resize**.

Evidence: [before](../../artifacts/document-image-performance/before.txt) and
[after](../../artifacts/document-image-performance/after.txt).

## Changes

- Structured resize previews now update the selected picture frame, media,
  caption container, and transform chrome in one animation-frame callback.
  They do not replace the page model or repaginate text while the pointer moves.
- The latest numeric size remains transient. Pointer release commits once and
  performs the ordinary layout/wrapping update. Cancellation restores the old
  frame without dirtying the document or adding an undo entry.
- Ordinary floated pictures in a structured page use the same preview path:
  the actual picture resizes alongside its handles, rather than only its hit box.
- A layout effect reapplies an active preview before paint if save/selection
  chrome renders and refreshes the canonical image HTML during the gesture.
  Saved projects still contain committed geometry, not that transient preview.
- Selecting an already selected image by stable ID no longer dispatches a
  redundant ProseMirror transaction just to begin another movement gesture.
- Ordinary flow-image dragging coalesces its ghost and insertion-indicator
  updates to one animation frame. Blur and node unmount now remove its pointer
  listeners and pending frame as well as its temporary DOM.

The drag collision/snap calculations, coordinate conversions, image crops,
captions, persisted schema, and existing commit/history paths remain in use.
Text wrapping settles at the release boundary. Fitted picture rows and stacks
preview their sibling frames through the existing image geometry calculation,
including caption measurement, while skipping article text allocation entirely.
This keeps group previews consistent with their eventual committed placement.

## Coverage

`e2e/document-image-transform-performance.spec.ts` uses the normal portable book
import and image-import UI. It verifies frozen text layout during dragging and
resizing, an actual visible frame preview, aligned chrome, no mid-gesture history
entry, survival across a save-status render, one commit on release, and rollback
on pointer cancellation. A second case checks an ordinary floated image beside
an existing spanning image. Fitted row and stack cases also require every sibling frame to match its
preview after release. These checks are included in browser smoke CI.

The existing resize unit cases at 0.5×, 0.75×, 1×, and 1.5× now require the text
exclusion to remain frozen during preview and grow after release. Their image
size, single update, undo, redo, click-only, and cancellation checks remain.
Additional unit checks prevent redundant selection transactions and verify that
the group-only geometry path matches committed frames without measuring text.

## Validation

- `npm test`: 79 files, 776 tests passed.
- `npm run build`: lint, TypeScript, and production build passed.
- Browser performance acceptance: all four cases passed, covering dense text,
  ordinary float, fitted row, and fitted stack.
- Book handoff acceptance: both translation/save and image-conversion cases passed.
- Twelve additional browser cases passed for photo/chrome alignment, secondary
  selection, span conversion, and save/reopen.
- The ordinary-flow drag/drop/undo case passed after adding an explicit focus
  assertion before typing its fixture. The previous run began typing before
  asynchronous editor focus completed and lost the opening letters before the
  gesture. A new pre-drag assertion verifies all fixture text before proceeding.
- Across the final focused runs, all 19 relevant browser cases passed. The
  amended drag test also passed ESLint.

Runtime evidence is Chromium on Linux. The native desktop renderer's physical
responsiveness has not been measured. The release also includes the pending native-close permission repair.
The unrelated package-lock changes are excluded.


## Body text handoff

The canonical paragraph used to become transparent as soon as editing started,
without checking whether the live native source had usable on-screen geometry.
The viewport synchronizer now enables that mask only after the measured source
intersects the editing viewport, and resets readiness when leaving the fragment.
If measurement is empty, the composed paragraph remains readable.

`document-text-visibility.spec.ts` checks later-column handoffs and deliberately
returns empty native Range measurements, verifies that composed text stays
visible, then restores measurement and verifies the live handoff. The original
intermittent disappearance was not reproduced directly on the local short or
dense fixtures; the failed-measurement path is reproduced explicitly.

Final handoff validation passed in both Chromium and Playwright WebKit (two
visibility cases each). The two existing book editing/save/conversion cases,
all 776 unit tests, and the production build also passed. Playwright WebKit
coverage is not physical native-window acceptance.
