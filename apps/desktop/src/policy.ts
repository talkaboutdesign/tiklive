/**
 * Decisions the main process makes about URLs, permissions, the sound player and
 * update messages. Kept free of Electron imports so they can be tested directly.
 */
import type { UpdateState } from "./updates/updateMachine.ts";

/**
 * Whether `url` is a page on the local server at `serverUrl` (e.g. "http://127.0.0.1:8080/").
 * Compares parsed origins, so look-alike hosts such as `127.0.0.1:8080.example.com` or
 * `127.0.0.1:8080@example.com` don't count.
 */
export const isServerUrl = (serverUrl: string, url: string): boolean => {
  if (!URL.canParse(url)) return false;
  return new URL(url).origin === new URL(serverUrl).origin;
};

/** Permissions the local pages use: the microphone (Media page) and copying overlay URLs. */
const ALLOWED_PERMISSIONS: ReadonlySet<string> = new Set(["media", "clipboard-sanitized-write"]);

/**
 * Whether a permission request from `url` is allowed. Only local pages get anything, and a
 * media request must be audio only: nothing here records the screen or the camera.
 */
export const permissionAllowed = (
  serverUrl: string,
  permission: string,
  url: string,
  mediaTypes: ReadonlyArray<string> = [],
): boolean =>
  ALLOWED_PERMISSIONS.has(permission) &&
  isServerUrl(serverUrl, url) &&
  mediaTypes.every((type) => type === "audio");

/** Web pages that aren't local open in the default browser, and only over http(s). */
export const canOpenExternally = (url: string): boolean => /^https?:\/\//i.test(url) && URL.canParse(url);

/**
 * Restarts allowed within a sliding window, so a player that keeps crashing stops being
 * restarted instead of looping forever.
 */
export class RestartLimiter {
  readonly #limit: number;
  readonly #windowMs: number;
  readonly #restarts: Array<number> = [];

  constructor(limit: number, windowMs: number) {
    this.#limit = limit;
    this.#windowMs = windowMs;
  }

  /** Records a restart at `now` and returns true, or returns false when the limit is reached. */
  tryRestart(now: number): boolean {
    while (this.#restarts.length && now - this.#restarts[0]! > this.#windowMs) this.#restarts.shift();
    if (this.#restarts.length >= this.#limit) return false;
    this.#restarts.push(now);
    return true;
  }
}

/** What "Check for Updates…" tells the user once the check finishes. Undefined: the window shows it. */
export const updateCheckMessage = (state: UpdateState): string | undefined => {
  switch (state.status) {
    case "disabled":
      return state.message ?? "Updates are off.";
    case "up-to-date":
      return `tiklive ${state.currentVersion} is the latest version.`;
    case "error":
      return `Couldn't check for updates: ${state.message ?? "unknown error"}`;
    default:
      return undefined;
  }
};
