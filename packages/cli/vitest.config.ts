import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
    env: { BANGER_NO_UPDATE_CHECK: "1" },
  },
});
