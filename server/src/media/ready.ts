// STUB (wave 1, the core agent replaces the body): what happens once an item is ready.
import type { Services } from '../services';

/**
 * Called by the processing jobs after an item's status became 'ready' (committed): the core
 * keeps search in step, tells people tagged at upload, and sends `media-changed`. Must not throw.
 */
export function onItemReady(s: Services, mediaId: string): void {
  void s;
  void mediaId;
}
