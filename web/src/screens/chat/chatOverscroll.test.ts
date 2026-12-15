import { afterEach, describe, expect, it } from 'vitest';
import { attachChatOverscrollLock } from './ui';

function touchEvent(
  type: 'touchstart' | 'touchmove' | 'touchend',
  touches: Array<{ clientX: number; clientY: number }>,
  cancelable = true,
): TouchEvent {
  const ev = new Event(type, { bubbles: true, cancelable }) as TouchEvent;
  Object.defineProperty(ev, 'touches', { value: touches });
  return ev;
}

function setMetrics(
  el: HTMLElement,
  {
    scrollHeight,
    clientHeight,
    scrollTop,
  }: { scrollHeight: number; clientHeight: number; scrollTop: number },
) {
  Object.defineProperty(el, 'scrollHeight', { value: scrollHeight, configurable: true });
  Object.defineProperty(el, 'clientHeight', { value: clientHeight, configurable: true });
  Object.defineProperty(el, 'scrollTop', { value: scrollTop, writable: true, configurable: true });
}

describe('attachChatOverscrollLock', () => {
  let root: HTMLDivElement;
  let detach: () => void;

  afterEach(() => {
    detach?.();
    root?.remove();
  });

  function setup() {
    root = document.createElement('div');
    root.className = 'chat-screen';
    const header = document.createElement('header');
    header.className = 'chat-header';
    const scroller = document.createElement('div');
    scroller.className = 'chat-scroll';
    scroller.style.overflowY = 'auto';
    const msg = document.createElement('div');
    scroller.appendChild(msg);
    const sheet = document.createElement('div');
    sheet.setAttribute('role', 'dialog');
    const sheetBody = document.createElement('div');
    sheet.appendChild(sheetBody);
    root.append(header, scroller, sheet);
    document.body.appendChild(root);
    detach = attachChatOverscrollLock(root);
    return { header, scroller, msg, sheetBody };
  }

  it('prevents pulling up past the bottom of the chat scroller', () => {
    const { scroller, msg } = setup();
    setMetrics(scroller, { scrollHeight: 1200, clientHeight: 600, scrollTop: 600 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 400 }]));
    // Dragging finger upward (dy < 0) tries to scroll down past the bottom.
    const pullUp = touchEvent('touchmove', [{ clientX: 100, clientY: 360 }]);
    msg.dispatchEvent(pullUp);
    expect(pullUp.defaultPrevented).toBe(true);
  });

  it('allows scrolling back up from the bottom', () => {
    const { scroller, msg } = setup();
    setMetrics(scroller, { scrollHeight: 1200, clientHeight: 600, scrollTop: 600 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 400 }]));
    // Dragging finger downward (dy > 0) scrolls up into earlier messages.
    const scrollUp = touchEvent('touchmove', [{ clientX: 100, clientY: 440 }]);
    msg.dispatchEvent(scrollUp);
    expect(scrollUp.defaultPrevented).toBe(false);
  });

  it('prevents pulling down past the top of the chat scroller', () => {
    const { scroller, msg } = setup();
    setMetrics(scroller, { scrollHeight: 1200, clientHeight: 600, scrollTop: 0 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 200 }]));
    const pullDown = touchEvent('touchmove', [{ clientX: 100, clientY: 240 }]);
    msg.dispatchEvent(pullDown);
    expect(pullDown.defaultPrevented).toBe(true);
  });

  it('allows normal scrolling in the middle of the chat', () => {
    const { scroller, msg } = setup();
    setMetrics(scroller, { scrollHeight: 1200, clientHeight: 600, scrollTop: 300 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 400 }]));
    const down = touchEvent('touchmove', [{ clientX: 100, clientY: 360 }]);
    msg.dispatchEvent(down);
    expect(down.defaultPrevented).toBe(false);

    const up = touchEvent('touchmove', [{ clientX: 100, clientY: 390 }]);
    msg.dispatchEvent(up);
    expect(up.defaultPrevented).toBe(false);
  });

  it('prevents dragging on non-scrolling chrome and non-overflowing scrollers', () => {
    const { header, scroller, msg } = setup();
    setMetrics(scroller, { scrollHeight: 400, clientHeight: 600, scrollTop: 0 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 300 }]));
    const shortDrag = touchEvent('touchmove', [{ clientX: 100, clientY: 260 }]);
    msg.dispatchEvent(shortDrag);
    expect(shortDrag.defaultPrevented).toBe(true);

    header.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 40 }]));
    const headerDrag = touchEvent('touchmove', [{ clientX: 100, clientY: 10 }]);
    header.dispatchEvent(headerDrag);
    expect(headerDrag.defaultPrevented).toBe(true);
  });

  it('leaves horizontal gestures, multi-touch, and dialogs alone', () => {
    const { scroller, msg, sheetBody } = setup();
    setMetrics(scroller, { scrollHeight: 1200, clientHeight: 600, scrollTop: 600 });

    msg.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 400 }]));
    const horiz = touchEvent('touchmove', [{ clientX: 160, clientY: 395 }]);
    msg.dispatchEvent(horiz);
    expect(horiz.defaultPrevented).toBe(false);

    msg.dispatchEvent(
      touchEvent('touchstart', [
        { clientX: 100, clientY: 400 },
        { clientX: 200, clientY: 400 },
      ]),
    );
    const pinch = touchEvent('touchmove', [
      { clientX: 90, clientY: 350 },
      { clientX: 210, clientY: 350 },
    ]);
    msg.dispatchEvent(pinch);
    expect(pinch.defaultPrevented).toBe(false);

    sheetBody.dispatchEvent(touchEvent('touchstart', [{ clientX: 100, clientY: 400 }]));
    const dialogDrag = touchEvent('touchmove', [{ clientX: 100, clientY: 360 }]);
    sheetBody.dispatchEvent(dialogDrag);
    expect(dialogDrag.defaultPrevented).toBe(false);
  });
});
