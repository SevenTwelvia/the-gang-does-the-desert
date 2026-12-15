import { afterEach, describe, expect, it, vi } from 'vitest';
import { attachServiceWorkerUpdates, checkForUpdate, getUpdateReadyForTest } from './updates';

function fakeSW(initialReg?: Partial<ServiceWorkerRegistration>, controller = true) {
  const listeners = new Map<string, Set<EventListener>>();
  let reg = initialReg as ServiceWorkerRegistration | undefined;
  const sw = {
    controller: controller ? ({} as ServiceWorker) : null,
    getRegistration: vi.fn(async () => reg),
    addEventListener: vi.fn((type: string, fn: EventListener) => {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    }),
    removeEventListener: vi.fn((type: string, fn: EventListener) => {
      listeners.get(type)?.delete(fn);
    }),
  } as unknown as ServiceWorkerContainer;
  const fire = (type: string) => {
    for (const fn of listeners.get(type) ?? []) fn(new Event(type));
  };
  const setReg = (next: Partial<ServiceWorkerRegistration> | undefined) => {
    reg = next as ServiceWorkerRegistration | undefined;
  };
  return { sw, fire, setReg };
}

describe('attachServiceWorkerUpdates', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('posts SKIP_WAITING to registration.waiting and reloads on controllerchange', async () => {
    const postMessage = vi.fn();
    const waiting = { state: 'installed', postMessage } as unknown as ServiceWorker;
    const { sw, fire } = fakeSW({ waiting });
    const reload = vi.fn();
    let onWaitingCb: () => void = () => undefined;

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting }) as ServiceWorkerRegistration,
      update: async () => undefined,
      onWaiting: (cb) => {
        onWaitingCb = cb;
      },
      reload,
    });
    onWaitingCb();
    await handle.sync();

    const apply = getUpdateReadyForTest();
    expect(apply).toBeTypeOf('function');
    apply!();
    await Promise.resolve();
    await Promise.resolve();

    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();

    fire('controllerchange');
    expect(reload).toHaveBeenCalledTimes(1);
    expect(getUpdateReadyForTest()).toBeNull();
    handle.cleanup();
  });

  it('reloads via fallback timer if controllerchange never fires on mobile Safari', async () => {
    vi.useFakeTimers();
    const postMessage = vi.fn();
    const waiting = { state: 'installed', postMessage } as unknown as ServiceWorker;
    const { sw } = fakeSW({ waiting });
    const reload = vi.fn();

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting }) as ServiceWorkerRegistration,
      update: async () => undefined,
      onWaiting: () => undefined,
      reload,
      fallbackMs: 1200,
    });
    await handle.sync();

    getUpdateReadyForTest()!();
    await vi.advanceTimersByTimeAsync(1200);

    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).toHaveBeenCalledTimes(1);
    handle.cleanup();
  });

  it('reloads immediately if the waiting worker already disappeared when Reload is tapped', async () => {
    const waiting = { state: 'installed', postMessage: vi.fn() } as unknown as ServiceWorker;
    const { sw, setReg } = fakeSW({ waiting });
    const reload = vi.fn();

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting }) as ServiceWorkerRegistration,
      update: async () => undefined,
      onWaiting: () => undefined,
      reload,
    });
    await handle.sync();
    expect(getUpdateReadyForTest()).not.toBeNull();

    // Waiting SW activated externally before the user tapped Reload.
    setReg({ waiting: null });
    getUpdateReadyForTest()!();
    await Promise.resolve();
    await Promise.resolve();

    expect(reload).toHaveBeenCalledTimes(1);
    expect(getUpdateReadyForTest()).toBeNull();
    handle.cleanup();
  });

  it('clears a stale banner when another tab activates the update', async () => {
    const waiting = { state: 'installed', postMessage: vi.fn() } as unknown as ServiceWorker;
    const { sw, fire, setReg } = fakeSW({ waiting });
    const reload = vi.fn();

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting }) as ServiceWorkerRegistration,
      update: async () => undefined,
      onWaiting: () => undefined,
      reload,
    });
    await handle.sync();
    expect(getUpdateReadyForTest()).not.toBeNull();

    setReg({ waiting: null });
    fire('controllerchange');
    await Promise.resolve();
    await Promise.resolve();

    expect(reload).not.toHaveBeenCalled();
    expect(getUpdateReadyForTest()).toBeNull();
    handle.cleanup();
  });

  it('does not reload on first-ever service worker claim', async () => {
    const { sw, fire } = fakeSW({ waiting: null }, false);
    const reload = vi.fn();

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting: null }) as ServiceWorkerRegistration,
      update: async () => undefined,
      onWaiting: () => undefined,
      reload,
    });
    await handle.sync();
    fire('controllerchange');

    expect(reload).not.toHaveBeenCalled();
    handle.cleanup();
  });

  it('checkForUpdate asks the registration to update and surfaces a waiting worker', async () => {
    const waiting = { state: 'installed', postMessage: vi.fn() } as unknown as ServiceWorker;
    const { sw, setReg } = fakeSW({ waiting: null });
    const update = vi.fn(async () => {
      setReg({ waiting });
    });

    const handle = attachServiceWorkerUpdates({
      sw,
      register: async () => ({ waiting: null }) as ServiceWorkerRegistration,
      update,
      onWaiting: () => undefined,
      reload: vi.fn(),
    });
    await handle.sync();
    expect(getUpdateReadyForTest()).toBeNull();

    checkForUpdate();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(update).toHaveBeenCalledTimes(1);
    expect(getUpdateReadyForTest()).toBeTypeOf('function');
    handle.cleanup();
  });
});
