import { useSyncExternalStore } from 'react';

/**
 * Whether a runtime restart started from this tab is still under way.
 * Pages use it to stay quiet about services that are expected to be down.
 */
let restarting = false;
const listeners = new Set<() => void>();

export function setRuntimeRestarting(value: boolean): void {
  if (restarting === value) return;
  restarting = value;
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRuntimeRestarting(): boolean {
  return useSyncExternalStore(subscribe, () => restarting, () => false);
}
