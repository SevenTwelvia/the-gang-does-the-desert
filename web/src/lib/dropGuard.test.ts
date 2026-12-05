import { afterEach, describe, expect, it } from 'vitest';
import { installDropGuard } from './dropGuard';

/** jsdom has no DragEvent: an event with a dataTransfer of the given types. */
function drag(type: 'dragover' | 'drop', types: string[]) {
  const e = new Event(type, { bubbles: true, cancelable: true }) as DragEvent;
  const dataTransfer = { types, dropEffect: 'copy' };
  Object.defineProperty(e, 'dataTransfer', { value: dataTransfer });
  return { e, dataTransfer };
}

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
  document.body.innerHTML = '';
});

describe('files dropped outside a drop zone', () => {
  it('don’t open in the tab (which would unload the app)', () => {
    stop = installDropGuard();
    const { e: over, dataTransfer } = drag('dragover', ['Files']);
    document.body.dispatchEvent(over);
    expect(over.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('none');
    const { e: drop } = drag('drop', ['Files']);
    document.body.dispatchEvent(drop);
    expect(drop.defaultPrevented).toBe(true);
  });

  it('leave drop zones and drags without files alone', () => {
    stop = installDropGuard();
    const zone = document.createElement('div');
    document.body.append(zone);
    zone.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      (ev as DragEvent).dataTransfer!.dropEffect = 'copy';
    });
    const { e: over, dataTransfer } = drag('dragover', ['Files']);
    zone.dispatchEvent(over);
    expect(dataTransfer.dropEffect).toBe('copy');
    const { e: text } = drag('drop', ['text/plain']);
    document.body.dispatchEvent(text);
    expect(text.defaultPrevented).toBe(false);
  });
});
