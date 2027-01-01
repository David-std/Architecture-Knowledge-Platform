import net from "node:net";

/** Where a local model answers for the whole of AKP. */
const LOCAL_PORT = 11434;
const PLACE = /^([a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?):(\d{1,5})$/iu;

/**
 * In a container, the loopback of a local model is that of the container, and
 * nothing listens there. `AKP_OLLAMA_FORWARD=host:port`, which only who runs
 * the server writes, brings it from where Ollama is. What spaces choose goes
 * on naming the loopback, so no setting of theirs reaches another address.
 */
export async function forwardLocalModels(
  place = process.env.AKP_OLLAMA_FORWARD?.trim(),
  port = LOCAL_PORT,
): Promise<net.Server | null> {
  if (!place) return null;
  const [, host, to] = PLACE.exec(place) ?? [];
  if (!host || !to || Number(to) < 1 || Number(to) > 65_535)
    throw new Error("AKP_OLLAMA_FORWARD must be host:port");
  const server = net.createServer((inside) => {
    const outside = net.connect(Number(to), host);
    inside.pipe(outside).pipe(inside);
    inside.on("error", () => outside.destroy());
    outside.on("error", () => inside.destroy());
    inside.on("close", () => outside.destroy());
    outside.on("close", () => inside.destroy());
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  // It must not keep the process alive on its own.
  server.unref();
  return server;
}
