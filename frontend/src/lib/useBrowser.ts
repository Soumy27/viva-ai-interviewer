"use client";

import { useSyncExternalStore } from "react";

const noop = () => () => {};

/** A value that only exists in the browser (localStorage, location). `null` during SSR. */
export function useBrowserValue<T extends string | null>(read: () => T): T | null {
  return useSyncExternalStore(noop, read, () => null);
}

const listeners = new Set<() => void>();
export function notifyStorage() {
  listeners.forEach((l) => l());
}
function subscribe(cb: () => void) {
  listeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

/** Reactive localStorage string. `undefined` while rendering on the server. */
export function useStoredString(key: string): string | null | undefined {
  return useSyncExternalStore(
    subscribe,
    () => window.localStorage.getItem(key),
    () => undefined,
  );
}
