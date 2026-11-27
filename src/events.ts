// Detects what happened between two snapshots: a build failed, recovered, passed unseen ...
import type { Snapshot } from './types.js';

export type BuildEvent = 'fail' | 'recover' | 'pass' | null;
export interface Finished { number: number; result: string | null }

export interface EventResult {
  event: BuildEvent;
  next: Finished | null;
  /** A build we have not reported before has finished (any result). */
  fresh: boolean;
}

/**
 * `watched` is the number of a build we saw running: when it finishes the user already
 * watched the stage animation, so a successful one is not replayed ('pass').
 */
export function detectEvent(prev: Finished | null, snap: Snapshot, watched: number | null = null): EventResult {
  const b = snap.build;
  if (!b || b.building) return { event: null, next: prev, fresh: false };
  const next: Finished = { number: b.number, result: b.result };
  if (!prev || prev.number === b.number) return { event: null, next, fresh: false }; // first sight / unchanged
  if (b.result === 'FAILURE') return { event: 'fail', next, fresh: true };
  if (b.result === 'SUCCESS') {
    if (prev.result === 'FAILURE') return { event: 'recover', next, fresh: true };
    return { event: watched === b.number ? null : 'pass', next, fresh: true }; // missed between two polls -> replay
  }
  return { event: null, next, fresh: true };
}
