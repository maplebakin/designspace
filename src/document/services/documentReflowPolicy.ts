/**
 * Reflow budget for the native text owner. Cheap pages refresh during a typing
 * burst; expensive/unknown pages keep the proven quiet-interval fallback.
 * This schedules the existing canonical compositor, not a second layout.
 * Leave room for a small burst of keystrokes even when composition is cheap.
 */
export const getStructuredReflowPolicy = (lastBuildMs: number) => {
  const measured = Number.isFinite(lastBuildMs) && lastBuildMs > 0;
  const cost = measured ? lastBuildMs : 0;
  return {
    liveDelayMs: measured && cost <= 40
      ? Math.max(360, Math.ceil(cost * 12))
      : null,
    idleDelayMs: Math.min(4000, Math.max(1200, Math.ceil(cost * 4))),
  };
};
