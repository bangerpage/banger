import type { Browser } from "playwright-core";
import { describe, expect, it } from "vitest";
import { BrowserLaunchError, BrowserNotFoundError, BrowserSandboxError, installHint, launchBrowser, sandboxEnabled } from "./browser.js";

const fake = { name: "fake" } as unknown as Browser;
const failWith = (message: string) => () => Promise.reject(new Error(message));
const fail = failWith("browserType.launch: Executable doesn't exist at /ms-playwright/chrome");
const noChrome = failWith("browserType.launch: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome");

describe("browser", () => {
  it("throws BrowserNotFoundError when both launchers fail", async () => {
    await expect(launchBrowser({ launchers: { chrome: fail, chromium: fail } })).rejects.toBeInstanceOf(BrowserNotFoundError);
  });

  it("says why a browser that is there did not start", async () => {
    const box = failWith("browserType.launch: \n╔══════╗\n║ Host system is missing dependencies to run browsers. ║\n╚══════╝");
    const library = failWith(
      "browserType.launch: Target page, context or browser has been closed\nBrowser logs:\n" +
        "[pid=1][err] chrome: error while loading shared libraries: libnss3.so: cannot open shared object file",
    );
    const error = await launchBrowser({ launchers: { chrome: box, chromium: library } }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BrowserLaunchError);
    expect(error).toMatchObject({ exitCode: 2 });
    expect((error as Error).message).toContain("Google Chrome: Host system is missing dependencies to run browsers.");
    expect((error as Error).message).toContain("Chromium: Target page, context or browser has been closed: ");
    expect((error as Error).message).toContain("libnss3.so");
  });

  it("reports a failed launch, not a missing browser, when only one of the two is absent", async () => {
    const timeout = failWith("browserType.launch: Timeout 180000ms exceeded.\nCall log:\n  - launching");
    await expect(launchBrowser({ launchers: { chrome: timeout, chromium: fail } })).rejects.toThrow(
      "the browser could not start (Google Chrome: Timeout 180000ms exceeded.)",
    );
    await expect(launchBrowser({ launchers: { chrome: noChrome, chromium: fail } })).rejects.toBeInstanceOf(BrowserNotFoundError);
  });

  it("falls back to chromium when chrome fails", async () => {
    await expect(launchBrowser({ launchers: { chrome: fail, chromium: () => Promise.resolve(fake) } })).resolves.toBe(fake);
  });

  it("prefers chrome", async () => {
    const chrome = { name: "chrome" } as unknown as Browser;
    await expect(launchBrowser({ launchers: { chrome: () => Promise.resolve(chrome), chromium: fail } })).resolves.toBe(chrome);
  });

  it("launches with the sandbox on unless told otherwise", async () => {
    const seen: boolean[] = [];
    const record = (sandbox: boolean) => (seen.push(sandbox), Promise.resolve(fake));
    await launchBrowser({ launchers: { chrome: record, chromium: fail } });
    await launchBrowser({ sandbox: false, warn: () => {}, launchers: { chrome: record, chromium: fail } });
    expect(seen).toEqual([true, false]);
  });

  it("warns when the sandbox is off", async () => {
    const warnings: string[] = [];
    await launchBrowser({ sandbox: false, warn: (m) => warnings.push(m), launchers: { chrome: () => Promise.resolve(fake), chromium: fail } });
    expect(warnings).toEqual([expect.stringContaining("BANGER_NO_SANDBOX=1")]);
  });

  it("reports a sandbox failure apart from a missing browser", async () => {
    const noSandbox = () => Promise.reject(new Error("No usable sandbox! Update your kernel"));
    await expect(launchBrowser({ launchers: { chrome: fail, chromium: noSandbox } })).rejects.toBeInstanceOf(BrowserSandboxError);
  });

  it("BANGER_NO_SANDBOX=1 alone turns the sandbox off", () => {
    expect(sandboxEnabled({})).toBe(true);
    expect(sandboxEnabled({ BANGER_NO_SANDBOX: "0" })).toBe(true);
    expect(sandboxEnabled({ BANGER_NO_SANDBOX: "1" })).toBe(false);
  });

  it("installHint names the playwright-core install command", () => {
    expect(installHint()).toMatch(/npx playwright-core@\d+\.\d+\.\d+\S* install chromium/);
  });
});
