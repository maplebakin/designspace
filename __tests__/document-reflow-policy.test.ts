import { describe, expect, it } from 'vitest';
import { getStructuredReflowPolicy } from '../src/document/services/documentReflowPolicy';

describe('structured document reflow budget', () => {
  it('coalesces cheap compositions on a bounded live cadence', () => {
    expect(getStructuredReflowPolicy(8)).toEqual({ liveDelayMs: 360, idleDelayMs: 1200 });
    expect(getStructuredReflowPolicy(30).liveDelayMs).toBe(360);
    expect(getStructuredReflowPolicy(31).liveDelayMs).toBe(372);
    expect(getStructuredReflowPolicy(40).liveDelayMs).toBe(480);
  });

  it('preserves the quiet-interval fallback for expensive and unmeasured layouts', () => {
    for (const cost of [0, -1, NaN, Infinity, 41, 100, 2000]) {
      expect(getStructuredReflowPolicy(cost).liveDelayMs).toBeNull();
    }
    expect(getStructuredReflowPolicy(2000).idleDelayMs).toBe(4000);
  });
});
