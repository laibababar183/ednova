import { vi } from "vitest";

/**
 * Tests ke liye chhota fake `chrome` API: storage.local (promise wala), storage.onChanged,
 * runtime.onMessageExternal aur tabs.create. `globalThis.chrome` par lagta hai.
 */
export function installFakeChrome(initial = {}) {
  const data = { ...initial };
  const changeListeners = new Set();
  const externalListeners = [];

  /** onChanged listeners ko tabdeeli batata hai (Chrome ki tarah). */
  function emit(changes) {
    for (const listener of changeListeners) listener(changes, "local");
  }

  const chrome = {
    data,
    externalListeners,
    storage: {
      local: {
        get: vi.fn(async (key) => (key in data ? { [key]: data[key] } : {})),
        set: vi.fn(async (items) => {
          Object.assign(data, items);
          emit(Object.fromEntries(Object.keys(items).map((k) => [k, {}])));
        }),
        remove: vi.fn(async (keys) => {
          const list = Array.isArray(keys) ? keys : [keys];
          for (const key of list) delete data[key];
          emit(Object.fromEntries(list.map((k) => [k, {}])));
        }),
      },
      onChanged: {
        addListener: (fn) => changeListeners.add(fn),
        removeListener: (fn) => changeListeners.delete(fn),
      },
    },
    runtime: {
      onMessageExternal: { addListener: (fn) => externalListeners.push(fn) },
    },
    tabs: { create: vi.fn() },
  };
  globalThis.chrome = chrome;
  return chrome;
}
