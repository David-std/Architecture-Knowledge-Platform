import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

/**
 * `fetch` for a service that answers when its work is done. Node's own gives
 * up after five minutes without an answer, whatever the caller allows, and a
 * scan of some thirty pages takes longer to read. Only `signal` ends this one.
 */
export async function longFetch(
  url: string,
  init: {
    method: "POST";
    headers: Record<string, string>;
    body: FormData;
    signal?: AbortSignal;
  },
): Promise<Response> {
  const { signal, ...rest } = init;
  const { headers, body } = new Request(url, rest);
  const send = new URL(url).protocol === "https:" ? httpsRequest : httpRequest;
  return new Promise((resolve, reject) => {
    const outgoing = send(
      url,
      {
        method: init.method,
        headers: Object.fromEntries(headers),
        ...(signal ? { signal } : {}),
      },
      (incoming) => {
        const status = incoming.statusCode ?? 502;
        resolve(
          new Response(
            status === 204 || status === 304
              ? null
              : (Readable.toWeb(incoming) as ReadableStream),
            { status },
          ),
        );
      },
    );
    outgoing.once("error", reject);
    pipeline(
      Readable.fromWeb(body as Parameters<typeof Readable.fromWeb>[0]),
      outgoing,
    ).catch(reject);
  });
}
