import { describe, expect, it } from "vitest";
import { compactTranscriptLine, scrubContextFrom, scrubText, type ScrubContext } from "./scrub.js";

const ctx = (over: Partial<ScrubContext> = {}): ScrubContext => ({
  secrets: [],
  home: "/Users/someone",
  osUser: "sotarok",
  runDirs: ["/var/folders/ab/T/banger-eval-X", "/private/var/folders/ab/T/banger-eval-X"],
  ...over,
});

describe("scrubText", () => {
  it("hides secrets from the environment and known token shapes", () => {
    const c = scrubContextFrom({ ANTHROPIC_API_KEY: "sk-ant-abcdefghijklmnopqrstuvwxyz", HOME: "/h", MY_TOKEN: "short" }, []);
    expect(c.secrets).toEqual(["sk-ant-abcdefghijklmnopqrstuvwxyz"]);
    const text = "key sk-ant-abcdefghijklmnopqrstuvwxyz and sk-proj_0123456789abcdefghij and ghp_0123456789abcdefghijkl and eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.abcdefghij";
    const out = scrubText(text, c);
    expect(out).toBe("key [redacted] and [redacted] and [redacted] and [redacted]");
  });

  it("hides a banger token, an AWS access key and a PEM private key, also after an escaped newline", () => {
    const token = "bgr_0123456789abcdef";
    const pem = "-----BEGIN OPENSSH PRIVATE KEY-----\nb3BlbnNzaC1rZXktdjEAAAAA\n-----END OPENSSH PRIVATE KEY-----";
    expect(scrubText(`t ${token} k AKIAIOSFODNN7EXAMPLE s ASIAIOSFODNN7EXAMPLE\n${pem}\nz`, ctx())).toBe("t [redacted] k [redacted] s [redacted]\n[redacted]\nz");
    const line = JSON.stringify({ text: `a\n${token}\nAKIAIOSFODNN7EXAMPLE\n${pem}` });
    expect(JSON.parse(scrubText(line, ctx())).text).toBe("a\n[redacted]\n[redacted]\n[redacted]");
    expect(scrubText("rgb_to_bgr_conversion", ctx())).toBe("rgb_to_bgr_conversion");
  });

  it("hides an API key, a GitHub token and a JWT that follow an escaped newline in a transcript line", () => {
    const tokens = [`sk-${"a".repeat(24)}`, `ghp_${"b".repeat(24)}`, `github_pat_${"c".repeat(24)}`, `eyJ${"d".repeat(10)}.${"e".repeat(10)}.${"f".repeat(10)}`];
    const line = JSON.stringify({ text: tokens.map((token) => `x\n${token}`).join(" ") });
    expect(JSON.parse(scrubText(line, ctx())).text).toBe(tokens.map(() => "x\n[redacted]").join(" "));
    expect(scrubText("a task-list and a mask-image", ctx())).toBe("a task-list and a mask-image");
  });

  it("hides a credential by its name and a URL with userinfo whatever its name is", () => {
    const c = scrubContextFrom(
      { ANTHROPIC_API_KEY: "plain-api-value", CLAUDE_CODE_OAUTH_TOKEN: "plain-oauth-value", HTTPS_PROXY: "http://user:secretpass@proxy.example:8080", SAMPLE_SERVICE_CRED: "ordinary-value-here", NO_AUTH_URL: "http://proxy.example:8080" },
      [],
    );
    const out = scrubText("a plain-api-value b plain-oauth-value c http://user:secretpass@proxy.example:8080 d ordinary-value-here e http://proxy.example:8080", c);
    expect(out).toBe("a [redacted] b [redacted] c [redacted] d ordinary-value-here e http://proxy.example:8080");
  });

  it("replaces both forms of the run dir without leaving /private behind, and the home path", () => {
    const out = scrubText("a /private/var/folders/ab/T/banger-eval-X/index.html b /var/folders/ab/T/banger-eval-X/x c /Users/someone/.zshrc", ctx());
    expect(out).toBe("a <run>/index.html b <run>/x c ~/.zshrc");
  });

  it("hides an uncommon account name as a path segment and as a word, not inside another word", () => {
    const out = scrubText("/Users/sotarok/x\ndrwx------@ 5 sotarok wheel 160 a\nsotarokx", ctx());
    expect(out).toBe("/Users/<user>/x\ndrwx------@ 5 <user> wheel 160 a\nsotarokx");
  });

  it.each(["root", "node", "runner", "user", "admin", "ubuntu"])("leaves %s alone as a word and hides it in a path", (osUser) => {
    const out = scrubText(`:root{--a:1} node dist/cli.js ${osUser} /home/${osUser}/x`, ctx({ osUser }));
    expect(out).toBe(`:root{--a:1} node dist/cli.js ${osUser} /home/<user>/x`);
  });

  it("hides addresses but not package pins", () => {
    expect(scrubText("write to me@example.com now", ctx())).toBe("write to <email> now");
    const pins = '<script src="https://cdn.jsdelivr.net/npm/@bangerpage/core@0.3.1-rc.1/dist/index.js"></script> the deck pins @bangerpage/core@0.3.0';
    expect(scrubText(pins, ctx())).toBe(pins);
  });
});

describe("compactTranscriptLine", () => {
  it("omits the base64 payload of an image and nothing else", () => {
    const line = JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", content: [{ type: "image", source: { type: "base64", media_type: "image/png", data: "A".repeat(100) } }] }] } });
    const out = JSON.parse(compactTranscriptLine(line));
    expect(out.message.content[0].content[0].source).toEqual({ type: "base64", media_type: "image/png", data: "<omitted 100 bytes>" });
  });

  it("returns a line that is not JSON, or has no image, as it was", () => {
    expect(compactTranscriptLine("{broken")).toBe("{broken");
    const plain = '{"a":  1}';
    expect(compactTranscriptLine(plain)).toBe(plain);
  });
});
