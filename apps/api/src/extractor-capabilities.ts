const KEPT_MS = 60_000;
let known: { at: number; audio: boolean } | null = null;

/** Whether the reader can write down audio here; asked once a minute. */
export async function canTranscribe(
  fetchImpl: typeof fetch = fetch,
): Promise<boolean> {
  if (known && Date.now() - known.at < KEPT_MS) return known.audio;
  let audio = false;
  try {
    const response = await fetchImpl(
      `${(process.env.AKP_EXTRACTOR_URL ?? "http://127.0.0.1:8090").replace(/\/$/u, "")}/v1/capabilities`,
      {
        headers: {
          "x-akp-extractor-token":
            process.env.AKP_EXTRACTOR_TOKEN ??
            "local-extractor-development-token",
        },
        signal: AbortSignal.timeout(2_500),
      },
    );
    const body = (await response.json()) as {
      capabilities?: Array<{ media: string; status: string }>;
    };
    audio = (body.capabilities ?? []).some(
      ({ media, status }) =>
        media === "audio-transcript" && status === "CONFIGURED",
    );
  } catch {
    // Not reachable now: nothing that needs it is offered.
  }
  known = { at: Date.now(), audio };
  return audio;
}
