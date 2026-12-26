import { describe, expect, it } from "vitest";
import { runPreview } from "./preview.js";

describe("preview --port", () => {
  it.each(["", "0x10", "1e3", "-1", "65536", " 80"])("rejects %j before anything starts", async (port) => {
    await expect(runPreview([`--port=${port}`, "package.json"])).rejects.toMatchObject({ exitCode: 2, message: `invalid --port: ${port}` });
  });
});
