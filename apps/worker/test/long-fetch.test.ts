import { createServer, type RequestListener } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { longFetch } from "../src/long-fetch.js";

const closing: Array<() => void> = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const close of closing.splice(0)) close();
});

async function serve(listener: RequestListener): Promise<string> {
  const server = createServer(listener);
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve()),
  );
  closing.push(() => {
    server.closeAllConnections();
    server.close();
  });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}

function form(content: string): FormData {
  const body = new FormData();
  body.set("file", new Blob([content]), "señal.md");
  body.set("page", "1");
  return body;
}

it("sends a form and reads the answer without the five minutes of fetch", async () => {
  vi.stubGlobal("fetch", () => {
    throw new Error("the five minutes are those of fetch");
  });
  const url = await serve((request, response) => {
    void new Response(request as unknown as ReadableStream, {
      headers: { "content-type": String(request.headers["content-type"]) },
    })
      .formData()
      .then(async (received) => {
        const file = received.get("file") as File;
        response.statusCode = 422;
        response.end(
          JSON.stringify({
            token: request.headers["x-token"],
            name: file.name,
            length: (await file.text()).length,
            page: received.get("page"),
          }),
        );
      });
  });
  const response = await longFetch(url, {
    method: "POST",
    headers: { "x-token": "t" },
    body: form("a".repeat(3_000_000)),
  });
  expect([response.ok, response.status]).toEqual([false, 422]);
  expect(await response.json()).toEqual({
    token: "t",
    name: "señal.md",
    length: 3_000_000,
    page: "1",
  });
});

it("stops when it is told to and when nobody answers", async () => {
  const url = await serve((request) => void request.resume());
  const controller = new AbortController();
  const pending = longFetch(url, {
    method: "POST",
    headers: {},
    body: form("a"),
    signal: controller.signal,
  });
  setTimeout(() => controller.abort(new Error("STAGE_TIMEOUT")), 50);
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  await expect(
    longFetch("http://127.0.0.1:1/", {
      method: "POST",
      headers: {},
      body: form("a"),
    }),
  ).rejects.toMatchObject({ code: "ECONNREFUSED" });
});

it("ends quietly when the connection drops halfway through the file", async () => {
  // Node went on reading a form that nobody was sending any more, and the
  // failure had nobody to tell: it took the whole worker down.
  const loose: unknown[] = [];
  const hear = (reason: unknown) => void loose.push(reason);
  const others = process.listeners("unhandledRejection");
  process.removeAllListeners("unhandledRejection");
  process.on("unhandledRejection", hear);
  try {
    const url = await serve((request) => request.socket.destroy());
    const failures = await Promise.all(
      Array.from({ length: 60 }, (_, index) =>
        longFetch(index % 2 ? url : "http://127.0.0.1:1/", {
          method: "POST",
          headers: {},
          body: form("a".repeat(400_000)),
        }).then(
          () => "answered",
          () => "failed",
        ),
      ),
    );
    expect(new Set(failures)).toEqual(new Set(["failed"]));
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(loose).toEqual([]);
  } finally {
    process.off("unhandledRejection", hear);
    for (const listener of others) process.on("unhandledRejection", listener);
  }
});
