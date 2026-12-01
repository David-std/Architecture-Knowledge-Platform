import { afterEach, describe, expect, it, vi } from "vitest";
import { PinnedOllamaAnswerWriter } from "../src/answer-writer-ollama.js";
const digest = "e".repeat(64),
  commit = "a".repeat(40);
const provider = () =>
  new PinnedOllamaAnswerWriter({
    model: "qwen2.5:7b-instruct",
    modelDigestSha256: digest,
    codeCommitSha: commit,
  });
const req = Buffer.from(
  JSON.stringify({
    model: "qwen2.5:7b-instruct",
    stream: false,
    format: { type: "object" },
  }),
);
afterEach(() => {
  vi.unstubAllGlobals();
});
describe("S2 local Ollama provider safety before sending SOURCE", () => {
  it.each([
    [
      {
        model: "../http://malicious",
        modelDigestSha256: digest,
        codeCommitSha: commit,
      },
      "UNSAFE_MODEL_NAME",
    ],
    [
      {
        model: "qwen2.5:7b-instruct",
        modelDigestSha256: "BAD",
        codeCommitSha: commit,
      },
      "DIGEST_REQUIRED",
    ],
    [
      {
        model: "qwen2.5:7b-instruct",
        modelDigestSha256: digest,
        codeCommitSha: "BAD",
      },
      "COMMIT_REQUIRED",
    ],
  ])("rejects unsafe or unpinned provider configuration", (cfg, code) => {
    expect(() => new PinnedOllamaAnswerWriter(cfg)).toThrow(code);
  });
  it("bounds the configurable call budget", () => {
    const base = {
      model: "qwen2.5:7b-instruct",
      modelDigestSha256: digest,
      codeCommitSha: commit,
    };
    for (const timeoutMs of [0, 999, 600001, 1.5])
      expect(
        () => new PinnedOllamaAnswerWriter({ ...base, timeoutMs }),
      ).toThrow("INVALID_TIMEOUT");
    expect(
      () => new PinnedOllamaAnswerWriter({ ...base, timeoutMs: 120000 }),
    ).not.toThrow();
  });
  it("allows only the explicitly isolated local DEV port, never a third-party endpoint", async () => {
    for (const unsafe of [
      "http://localhost:11439",
      "http://127.0.0.1:11440",
      "http://evil.invalid:11439",
      "http://127.0.0.1:11439/user-controlled-path",
    ]) {
      expect(
        () =>
          new PinnedOllamaAnswerWriter({
            model: "qwen2.5:7b-instruct",
            modelDigestSha256: digest,
            codeCommitSha: commit,
            baseUrl: unsafe as "http://127.0.0.1:11439",
          }),
      ).toThrow("UNSAFE_PROVIDER_BASE");
    }
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [{ name: "qwen2.5:7b-instruct", digest }],
          }),
        ),
      )
      .mockResolvedValueOnce(new Response('{"done":true}'));
    vi.stubGlobal("fetch", mock);
    const native = new PinnedOllamaAnswerWriter({
      model: "qwen2.5:7b-instruct",
      modelDigestSha256: digest,
      codeCommitSha: commit,
      baseUrl: "http://127.0.0.1:11439",
    });
    expect(new TextDecoder().decode(await native.generate(req))).toBe(
      '{"done":true}',
    );
    expect(mock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:11439/api/tags");
    expect(mock.mock.calls[1]?.[0]).toBe("http://127.0.0.1:11439/api/chat");
  });

  it("refuses stale model digest BEFORE sending any source to /api/chat", async () => {
    const mock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            models: [
              {
                name: "qwen2.5:7b-instruct",
                digest: "f".repeat(64),
              },
            ],
          }),
          { status: 200 },
        ),
    );
    vi.stubGlobal("fetch", mock);
    await expect(provider().generate(req)).rejects.toThrow(
      "MODEL_DIGEST_MISMATCH",
    );
    expect(mock).toHaveBeenCalledTimes(1);
    expect(mock.mock.calls[0]?.[0]).toBe("http://127.0.0.1:11434/api/tags");
  });
  it("sends frozen bytes unchanged to loopback only after model pin", async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "qwen2.5:7b-instruct",
                digest,
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response('{"done":true}', { status: 200 }));
    vi.stubGlobal("fetch", mock);
    const raw = await provider().generate(req);
    expect(new TextDecoder().decode(raw)).toBe('{"done":true}');
    expect(mock).toHaveBeenCalledTimes(2);
    expect(mock.mock.calls[1]?.[0]).toBe("http://127.0.0.1:11434/api/chat");
    const init = mock.mock.calls[1]?.[1] as RequestInit;
    expect(init.redirect).toBe("error");
    expect(Buffer.from(init.body as Uint8Array)).toEqual(req);
    expect(init.method).toBe("POST");
  });
  it("refuses a forged model in a sent body before any I/O", async () => {
    const mock = vi.fn();
    vi.stubGlobal("fetch", mock);
    await expect(
      provider().generate(
        Buffer.from(
          JSON.stringify({
            model: "other:latest",
          }),
        ),
      ),
    ).rejects.toThrow("MODEL_MISMATCH");
    expect(mock).not.toHaveBeenCalled();
  });
  it("rejects concurrent native provider calls without sending duplicate SOURCE", async () => {
    let release: (response: Response) => void = () => {};
    const pending = new Promise<Response>((resolve) => {
      release = resolve;
    });
    const mock = vi
      .fn()
      .mockImplementationOnce(() => pending)
      .mockResolvedValueOnce(new Response('{"done":true}', { status: 200 }));
    vi.stubGlobal("fetch", mock);
    const local = provider();
    const first = local.generate(req);
    await expect(local.generate(req)).rejects.toThrow("PROVIDER_BUSY");
    expect(mock).toHaveBeenCalledTimes(1);
    release(
      new Response(
        JSON.stringify({
          models: [
            {
              name: "qwen2.5:7b-instruct",
              digest,
            },
          ],
        }),
        { status: 200 },
      ),
    );
    expect(new TextDecoder().decode(await first)).toBe('{"done":true}');
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("keeps the provider busy until the response body has finished", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const tags = () =>
      new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b-instruct", digest }],
        }),
      );
    const mock = vi
      .fn()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response(body))
      .mockRejectedValueOnce(new Error("UNEXPECTED_DUPLICATE_IO"));
    vi.stubGlobal("fetch", mock);
    const local = provider();
    const first = local.generate(req);
    try {
      await vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
      await expect(local.generate(req)).rejects.toThrow("PROVIDER_BUSY");
      expect(mock).toHaveBeenCalledTimes(2);
    } finally {
      controller.enqueue(new TextEncoder().encode('{"done":true}'));
      controller.close();
      expect(new TextDecoder().decode(await first)).toBe('{"done":true}');
    }
    mock
      .mockReset()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response('{"done":true}'));
    expect(new TextDecoder().decode(await local.generate(req))).toBe(
      '{"done":true}',
    );
  });
  it("releases the busy state after a response body read fails", async () => {
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const body = new ReadableStream<Uint8Array>({
      start(value) {
        controller = value;
      },
    });
    const tags = () =>
      new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b-instruct", digest }],
        }),
      );
    const mock = vi
      .fn()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response(body));
    vi.stubGlobal("fetch", mock);
    const local = provider();
    const first = local.generate(req);
    const failed = expect(first).rejects.toThrow("BODY_READ_FAILED");
    try {
      await vi.waitFor(() => expect(mock).toHaveBeenCalledTimes(2));
      await expect(local.generate(req)).rejects.toThrow("PROVIDER_BUSY");
    } finally {
      controller.error(new Error("BODY_READ_FAILED"));
      await failed;
    }
    mock
      .mockReset()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response('{"done":true}'));
    expect(new TextDecoder().decode(await local.generate(req))).toBe(
      '{"done":true}',
    );
  });
  it("propagates a bounded chat timeout and safely releases the single-flight lease", async () => {
    const tags = () =>
      new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b-instruct", digest }],
        }),
        { status: 200 },
      );
    const mock = vi
      .fn()
      .mockResolvedValueOnce(tags())
      .mockRejectedValueOnce(new DOMException("synthetic", "TimeoutError"));
    vi.stubGlobal("fetch", mock);
    const local = provider();
    await expect(local.generate(req)).rejects.toMatchObject({
      name: "TimeoutError",
    });
    expect(mock).toHaveBeenCalledTimes(2);
    mock
      .mockReset()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response('{"done":true}', { status: 200 }));
    expect(new TextDecoder().decode(await local.generate(req))).toBe(
      '{"done":true}',
    );
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("measures digest pin and chat separately without retaining prompt or response content", async () => {
    const local = provider();
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [{ name: "qwen2.5:7b-instruct", digest }],
          }),
        ),
      )
      .mockResolvedValueOnce(new Response('{"done":true}'));
    vi.stubGlobal("fetch", mock);
    expect(new TextDecoder().decode(await local.generate(req))).toBe(
      '{"done":true}',
    );
    expect(local.getLastPhaseTiming()).toMatchObject({
      schema: "akp.s2.local-writer-phase-timing.v1",
      phase: "DONE",
    });
    const timing = local.getLastPhaseTiming()!;
    expect(timing.pinMs).toBeGreaterThanOrEqual(0);
    expect(timing.chatMs).toBeGreaterThanOrEqual(0);
    expect(timing.totalMs).toBeGreaterThanOrEqual(0);
    expect(Object.isFrozen(timing)).toBe(true);
    expect(Object.keys(timing).sort()).toEqual([
      "chatMs",
      "phase",
      "pinMs",
      "schema",
      "totalMs",
    ]);
    expect(JSON.stringify(timing)).not.toContain("qwen2.5");
    expect(JSON.stringify(timing)).not.toContain("done");
  });
  it("retains only phase and elapsed time when a pinned chat fails, never the model response", async () => {
    const local = provider();
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [{ name: "qwen2.5:7b-instruct", digest }],
          }),
        ),
      )
      .mockRejectedValueOnce(
        new DOMException("private synthetic response", "TimeoutError"),
      );
    vi.stubGlobal("fetch", mock);
    await expect(local.generate(req)).rejects.toMatchObject({
      name: "TimeoutError",
    });
    const timing = local.getLastPhaseTiming()!;
    expect(timing).toMatchObject({ phase: "CHAT" });
    expect(timing.pinMs).toBeGreaterThanOrEqual(0);
    expect(timing.chatMs).toBeGreaterThanOrEqual(0);
    expect(JSON.stringify(timing)).not.toContain("private synthetic");
    mock
      .mockReset()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({ models: [{ name: "qwen2.5:7b-instruct", digest }] }),
        ),
      )
      .mockResolvedValueOnce(new Response('{"done":true}'));
    await local.generate(req);
    expect(local.getLastPhaseTiming()?.phase).toBe("DONE");
  });
  it("fails closed on a provider HTTP 500 and permits a clean retry without retaining backend details", async () => {
    const local = provider();
    const tags = () =>
      new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b-instruct", digest }],
        }),
        { status: 200 },
      );
    const mock = vi
      .fn()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(
        new Response("synthetic private backend diagnostic", {
          status: 500,
        }),
      );
    vi.stubGlobal("fetch", mock);

    await expect(local.generate(req)).rejects.toThrow(
      "ANSWER_WRITER_PROVIDER_HTTP_ERROR",
    );
    expect(mock).toHaveBeenCalledTimes(2);
    const timing = local.getLastPhaseTiming();
    expect(timing).toMatchObject({
      schema: "akp.s2.local-writer-phase-timing.v1",
      phase: "CHAT",
    });
    expect(JSON.stringify(timing)).not.toContain(
      "synthetic private backend diagnostic",
    );

    mock
      .mockReset()
      .mockResolvedValueOnce(tags())
      .mockResolvedValueOnce(new Response('{"done":true}', { status: 200 }));
    expect(new TextDecoder().decode(await local.generate(req))).toBe(
      '{"done":true}',
    );
    expect(local.getLastPhaseTiming()?.phase).toBe("DONE");
  });

  it("records pin-only timing and sends no SOURCE on digest mismatch", async () => {
    const local = provider();
    const mock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          models: [{ name: "qwen2.5:7b-instruct", digest: "f".repeat(64) }],
        }),
      ),
    );
    vi.stubGlobal("fetch", mock);
    await expect(local.generate(req)).rejects.toThrow("MODEL_DIGEST_MISMATCH");
    expect(local.getLastPhaseTiming()).toMatchObject({
      phase: "PIN",
      chatMs: null,
    });
    expect(mock).toHaveBeenCalledTimes(1);
  });

  it("rejects oversized untrusted provider bytes", async () => {
    const mock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            models: [
              {
                name: "qwen2.5:7b-instruct",
                digest,
              },
            ],
          }),
          { status: 200 },
        ),
      )
      .mockResolvedValueOnce(new Response("A".repeat(263000), { status: 200 }));
    vi.stubGlobal("fetch", mock);
    await expect(provider().generate(req)).rejects.toThrow(
      "RESPONSE_TOO_LARGE",
    );
  });
});
