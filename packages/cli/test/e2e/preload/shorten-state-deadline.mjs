// Fires every 60,000ms timer of the CLI after 10,000ms, so a test can reach the default state deadline without waiting it
// out. Only that exact delay changes: a different default is left alone, and the test that loads this fails.
globalThis.setTimeout = new Proxy(globalThis.setTimeout, {
  apply(target, thisArg, [callback, ms, ...args]) {
    return Reflect.apply(target, thisArg, [callback, ms === 60_000 ? 10_000 : ms, ...args]);
  },
});
