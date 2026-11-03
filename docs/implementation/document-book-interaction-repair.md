# Book text and picture interaction repairs

Date: 2026-11-03. Baseline: `b11f8ae9`.
Audit: [book interaction audit](../audits/2026-11-03-document-interaction-audit.md).

## Result

The three reproduced editing defects are repaired in Document mode. Translation
text remains visible as it grows, picture layout conversions retain selection,
and switching between spanning pictures and front/behind overlays preserves
their visible page frame when it fits the destination layout.

The repairs also close two related ownership defects exposed during validation:
draft-store renders could restore the old paragraph underneath the live text,
and a drag beginning in native text could be collapsed by the compatibility
click at its endpoint.

## Text visibility and selection

The native text source now has one vertical flow with automatic height. A
fixed-height CSS column container could create implicit overflow columns even
with `column-count: 1`, placing new text outside the editing viewport.

The active fragment keeps its canonical dimensions while typing. Its native
source pans vertically as needed to keep the browser caret visible. Browser
selection geometry is preferred over the editor's calculated caret position at
wrapped line boundaries. Other columns, picture exclusions, and picture frames
stay unchanged during the burst; full page composition still happens at the
existing edit boundaries. This preserves the existing typing-performance
contract instead of introducing a full page rebuild on each keystroke.

The canonical-fragment mask is now part of the rendered HTML, memoized by model
and active fragment ID. React no longer replaces an imperative mask with the
original unmasked HTML during a draft update. Only the fragment with a live
replacement is hidden; its other continuations remain visible.

Native selection inside the active viewport remains browser-owned. A drag that
leaves it extends through the composed page using mapped document positions.
Its pointer move/release observation runs in capture phase so an intervening
canonical text handler cannot hide the release. The following compatibility
click is consumed for a completed text drag, preventing the empty-body focus
forwarder from replacing the selected range with a caret. Cancellation, blur,
and unmount release the transient gesture and pending animation frame.

## Picture selection and placement

Deleting an image node during conversion no longer starts a text-editing session
merely because the resulting PM selection is textual. Native text input remains
the fallback evidence for beginning live editing before a focus state update.
Flow-to-overlay conversion blurs the source editor and avoids scheduling a late
text focus. The reverse conversion selects the inserted picture by stable ID
before focusing. Text blur releases only text projection, preserving a newer
picture or overlay owner.

Flow-to-overlay conversion measures the current visible picture frame against
the page export root and converts client coordinates to unzoomed page space.
It preserves visible size as well as position, crop, caption, asset, and ID.
If no visible frame can be measured, conversion leaves the source image intact.

Overlay-to-span conversion uses a pure geometry helper to choose the span start
column and custom X offset nearest the existing page frame. Y is converted from
page space to the content origin used by positioned image nodes. It clamps
only when the requested frame cannot fit inside a valid destination span.

No persisted schema version or new project field was introduced. Existing
picture geometry, stable IDs, named styles, save/reopen, and project history
remain the storage contracts. These changes do not add freely positioned text
frames or automatic flow between pages.

## Regression coverage

`document-book-interactions.spec.ts` exercises the actual book fixture through
the normal project-file import UI. It covers:

- a growing typed paragraph and a longer pasted replacement;
- caret visibility beyond the old fragment bounds;
- retaining the canonical mask after the draft-store update;
- no full compositor rebuild or picture movement during that typing burst;
- handing the live draft directly to picture conversion;
- repeated front, behind, and span conversions with selection retained;
- preserving picture position and size through conversion and save/reopen;
- retaining translated content after save/reopen and undoing subsequent typing.

The browser smoke job now includes this file. Focused geometry unit tests cover
right-hand spans, custom offsets, wider spans, and necessary clamping. The
existing conversion transaction test supplies jsdom's missing frame geometry
and verifies that the overlay retains it.

The older photo alignment test now checks six actual ten-point zoom steps from
its starting scale instead of requiring a particular fit-to-window percentage.
Visual page fixtures explicitly use the original reviewed 798px Letter-sheet
height, independent of toolbar height. Native caret tests sample the caret and
viewport together after the animation-frame handoff. No screenshot reference or
pixel tolerance was changed.

## Validation

- Full Vitest suite: **78 files, 769 tests passed**.
- Focused editor, positioned-image, selection, history, and placement checks:
  **126 tests passed** after extending the interaction repair.
- `npm run build`: passed (zero-warning ESLint gate, TypeScript, production build).
- All six structured text hit-testing/selection tests and the mixed
  text/photo/reference save/reopen workflow: **7/7 passed**.
- The three previously blocked visual checks: **3/3 passed**, using the
  existing screenshots unchanged.
- Picture, undo, page-space, save/reopen, and new book regressions: **36/36 passed**.
- Autosave and typing-performance checks, run without other test workloads:
  **6/6 passed**, including the five-second burst with no compositor rebuild
  or autosave during typing.
- These batches cover **50 distinct browser scenarios**; overlapping checks
  are not counted twice. The final focused text/picture/reference handoff
  rerun passed **9/9**, and the final production build passed again.

One broad run overlapped the full unit suite and reported an autosave state-churn
timing failure. All four autosave tests passed in the subsequent one-worker run.
No autosave assertion or production debounce duration was relaxed.

Evidence: [repaired editing screen](../../artifacts/document-book-repair/typing-visible.png)
and [caret/mask measurements](../../artifacts/document-book-repair/typing-measurements.txt).
In the original 272-character reproduction the caret previously reached
x=965.84 outside the viewport's x=854.67 right edge; it now remains inside the
same viewport, and the old canonical paragraph remains transparent after the
draft update.

## Acceptance boundary

Runtime validation uses isolated Chromium projects on Linux. The user's saved
book project and browser database were not opened or modified. Native
Tauri/WebKitGTK input, operating-system file dialogs, and physical print output
still require direct acceptance on that renderer; browser success does not
establish those results. No commit or push was performed.
