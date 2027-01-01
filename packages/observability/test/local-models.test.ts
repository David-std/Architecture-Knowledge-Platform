import http from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { forwardLocalModels } from "../src/local-models.js";

it("answers on the loopback with what is elsewhere", async () => {
  const model = http.createServer((_, response) => response.end("a model"));
  await new Promise<void>((done) => model.listen(0, "127.0.0.1", done));
  const { port } = model.address() as AddressInfo;
  const forward = (await forwardLocalModels(`localhost:${port}`, 0))!;
  const here = (forward.address() as AddressInfo).port;
  try {
    const answer = await fetch(`http://127.0.0.1:${here}/api/tags`, {
      headers: { connection: "close" },
    });
    expect(await answer.text()).toBe("a model");
  } finally {
    forward.close();
    model.close();
  }
});

it("does nothing unless it is told where, and refuses what is not a place", async () => {
  expect(await forwardLocalModels("")).toBeNull();
  for (const place of ["http://a:1", "host", "host:0", "host:99999", "a b:1"])
    await expect(forwardLocalModels(place, 0)).rejects.toThrow(
      "AKP_OLLAMA_FORWARD",
    );
});
