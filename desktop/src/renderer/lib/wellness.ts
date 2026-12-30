import { useEffect, useSyncExternalStore } from "react";
import type { WellnessStatus } from "@shared/wellness";
import { call, hasBridge } from "./api";
import { onEntity } from "./store";

let current: WellnessStatus | null = null;
let subscribed = false;
const listeners = new Set<() => void>();

function notifyAll() {
  for (const fn of listeners) fn();
}

export function setWellnessStatus(next: WellnessStatus | null) {
  current = next;
  notifyAll();
}

function ensureStarted() {
  if (subscribed || !hasBridge()) return;
  subscribed = true;
  onEntity((type, payload) => {
    if (type === "wellness" && payload) {
      current = payload as WellnessStatus;
      notifyAll();
    }
  });
  void call<WellnessStatus>("wellness.status", {}, { quiet: true })
    .then((res) => {
      if (res) {
        current = res;
        notifyAll();
      }
    })
    .catch(() => undefined);
}

export function useWellnessStatus(): WellnessStatus | null {
  useEffect(() => {
    ensureStarted();
  }, []);
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => current,
  );
}
