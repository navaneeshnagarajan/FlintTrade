import { useSyncExternalStore } from "react";

export type Settled = { ok: true; value: unknown } | { ok: false; error: unknown };

export interface SingleFlight {
  /** True while a request started through `sendOnce` has no reply. */
  isInFlight: () => boolean;
  useInFlight: () => boolean;
  /**
   * Start a request unless one is already pending. Returns null when one is,
   * and sends nothing. The flag releases on success, failure or a throw.
   */
  sendOnce: <T>(send: () => Promise<T>) => Promise<T> | null;
  /**
   * Called with how each request settles, whoever started it, before the
   * in-flight flag releases. Returns the unsubscribe function.
   */
  onSettled: (listener: (result: Settled) => void) => () => void;
}

export function createSingleFlight(): SingleFlight {
  let inFlight = false;
  const listeners = new Set<() => void>();
  const settledListeners = new Set<(result: Settled) => void>();

  const setInFlight = (next: boolean): void => {
    if (inFlight === next) return;
    inFlight = next;
    listeners.forEach((listener) => listener());
  };
  const subscribe = (listener: () => void): (() => void) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  };
  const notifySettled = (result: Settled): void => {
    settledListeners.forEach((listener) => listener(result));
  };
  const isInFlight = (): boolean => inFlight;

  return {
    isInFlight,
    useInFlight: () => useSyncExternalStore(subscribe, isInFlight, () => false),
    sendOnce: <T,>(send: () => Promise<T>): Promise<T> | null => {
      if (inFlight) return null;
      setInFlight(true);
      let request: Promise<T>;
      try {
        request = send();
      } catch (error) {
        request = Promise.reject(error);
      }
      return request
        .then(
          (value) => {
            notifySettled({ ok: true, value });
            return value;
          },
          (error: unknown) => {
            notifySettled({ ok: false, error });
            throw error;
          },
        )
        .finally(() => setInFlight(false));
    },
    onSettled: (listener) => {
      settledListeners.add(listener);
      return () => settledListeners.delete(listener);
    },
  };
}
