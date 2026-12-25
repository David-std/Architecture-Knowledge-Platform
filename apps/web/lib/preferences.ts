"use client";

import { useSyncExternalStore } from "react";

/**
 * Personal starting values, kept in this browser. They only prefill an
 * option the person can still change on the page; they grant nothing.
 */
const DEFAULTS = {
  /** Ask answers from reviewed knowledge only. */
  reviewedOnly: true,
  /** Uploaded files are read by models on this server only. */
  localModelsOnly: false,
  /** Drawings that move on their own. */
  animations: true,
} as const;

export type Preference = keyof typeof DEFAULTS;

const EVENT = "akp-preference";
const storageKey = (name: Preference) => `akp.preference.${name}`;

export function readPreference(name: Preference): boolean {
  try {
    const stored = window.localStorage.getItem(storageKey(name));
    return stored === null ? DEFAULTS[name] : stored === "true";
  } catch {
    return DEFAULTS[name];
  }
}

export function writePreference(name: Preference, value: boolean): void {
  try {
    window.localStorage.setItem(storageKey(name), String(value));
  } catch {
    // Storage can be blocked; the page keeps its own option.
  }
  window.dispatchEvent(new Event(EVENT));
}

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

/** The value now, in step with other tabs and with the sidebar's switch. */
export function usePreference(
  name: Preference,
): [value: boolean, set: (value: boolean) => void] {
  const value = useSyncExternalStore(
    subscribe,
    () => readPreference(name),
    () => DEFAULTS[name],
  );
  return [value, (next) => writePreference(name, next)];
}
