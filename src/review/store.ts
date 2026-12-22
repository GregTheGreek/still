/** A small store the session writes and React reads (useSyncExternalStore). */

import { useSyncExternalStore } from "react";

export class Store<T extends object> {
  private listeners = new Set<() => void>();
  constructor(private state: T) {}
  get = () => this.state;
  set(patch: Partial<T>) {
    if (Object.entries(patch).every(([k, v]) => this.state[k as keyof T] === v)) return;
    this.state = { ...this.state, ...patch };
    for (const l of this.listeners) l();
  }
  subscribe = (l: () => void) => {
    this.listeners.add(l);
    return () => this.listeners.delete(l);
  };
}

export function useStore<T extends object, S>(store: Store<T>, pick: (state: T) => S): S {
  return useSyncExternalStore(store.subscribe, () => pick(store.get()));
}
