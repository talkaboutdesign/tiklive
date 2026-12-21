import { describe, expect, it } from "@effect/vitest";
import {
  canOpenExternally,
  isServerUrl,
  permissionAllowed,
  RestartLimiter,
  updateCheckMessage,
} from "./policy.ts";

const SERVER = "http://127.0.0.1:8080/";

describe("isServerUrl", () => {
  it("accepts pages on the local server", () => {
    expect(isServerUrl(SERVER, "http://127.0.0.1:8080/")).toBe(true);
    expect(isServerUrl(SERVER, "http://127.0.0.1:8080/overlays/chat.html?username=demo")).toBe(true);
    expect(isServerUrl(SERVER, "http://127.0.0.1:8080")).toBe(true);
  });

  it("rejects other hosts, ports, schemes and look-alikes", () => {
    for (const url of [
      "http://127.0.0.1:8081/",
      "https://127.0.0.1:8080/",
      "http://localhost:8080/",
      "http://127.0.0.1:8080.example.com/",
      "http://127.0.0.1:8080@example.com/",
      "https://example.com/?next=http://127.0.0.1:8080/",
      "file:///etc/passwd",
      "javascript:alert(1)",
      "not a url",
      "",
    ]) {
      expect(isServerUrl(SERVER, url), url).toBe(false);
    }
  });
});

describe("permissionAllowed", () => {
  it("allows the microphone and clipboard writes for local pages", () => {
    expect(permissionAllowed(SERVER, "media", `${SERVER}media.html`, ["audio"])).toBe(true);
    expect(permissionAllowed(SERVER, "clipboard-sanitized-write", `${SERVER}overlays.html`)).toBe(true);
  });

  it("refuses video and screen capture, even locally", () => {
    expect(permissionAllowed(SERVER, "media", SERVER, ["audio", "video"])).toBe(false);
    expect(permissionAllowed(SERVER, "media", SERVER, ["video"])).toBe(false);
    expect(permissionAllowed(SERVER, "display-capture", SERVER)).toBe(false);
  });

  it("refuses other permissions and other origins", () => {
    expect(permissionAllowed(SERVER, "geolocation", SERVER)).toBe(false);
    expect(permissionAllowed(SERVER, "notifications", SERVER)).toBe(false);
    expect(permissionAllowed(SERVER, "media", "https://example.com/", ["audio"])).toBe(false);
    expect(permissionAllowed(SERVER, "clipboard-sanitized-write", "")).toBe(false);
  });
});

describe("canOpenExternally", () => {
  it("opens only http(s) links", () => {
    expect(canOpenExternally("https://www.tiktok.com/@someone/live")).toBe(true);
    expect(canOpenExternally("http://example.com/")).toBe(true);
    expect(canOpenExternally("file:///Applications/Calculator.app")).toBe(false);
    expect(canOpenExternally("smb://server/share")).toBe(false);
    expect(canOpenExternally("javascript:alert(1)")).toBe(false);
    expect(canOpenExternally("https://")).toBe(false);
  });
});

describe("RestartLimiter", () => {
  it("allows restarts up to the limit within the window", () => {
    const limiter = new RestartLimiter(3, 1000);
    expect([0, 10, 20, 30].map((t) => limiter.tryRestart(t))).toEqual([true, true, true, false]);
  });

  it("allows restarts again once old ones leave the window", () => {
    const limiter = new RestartLimiter(2, 1000);
    expect(limiter.tryRestart(0)).toBe(true);
    expect(limiter.tryRestart(500)).toBe(true);
    expect(limiter.tryRestart(900)).toBe(false);
    expect(limiter.tryRestart(1001)).toBe(true); // the restart at 0 has expired
    expect(limiter.tryRestart(1200)).toBe(false);
  });

  it("does not count refused attempts", () => {
    const limiter = new RestartLimiter(1, 1000);
    expect(limiter.tryRestart(0)).toBe(true);
    for (let t = 100; t <= 1000; t += 100) expect(limiter.tryRestart(t)).toBe(false);
    expect(limiter.tryRestart(1001)).toBe(true);
  });
});

describe("updateCheckMessage", () => {
  const state = { currentVersion: "1.2.3", channel: "latest" } as const;

  it("explains the outcome of a finished check", () => {
    expect(updateCheckMessage({ ...state, status: "up-to-date" })).toBe(
      "tiklive 1.2.3 is the latest version.",
    );
    expect(updateCheckMessage({ ...state, status: "error", message: "offline" })).toBe(
      "Couldn't check for updates: offline",
    );
    expect(updateCheckMessage({ ...state, status: "error" })).toBe(
      "Couldn't check for updates: unknown error",
    );
    expect(updateCheckMessage({ ...state, status: "disabled", message: "Development build" })).toBe(
      "Development build",
    );
    expect(updateCheckMessage({ ...state, status: "disabled" })).toBe("Updates are off.");
  });

  it("leaves found updates to the window", () => {
    expect(updateCheckMessage({ ...state, status: "available", availableVersion: "1.3.0" })).toBeUndefined();
    expect(updateCheckMessage({ ...state, status: "downloaded" })).toBeUndefined();
  });
});
