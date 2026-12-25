"use client";

import { useEffect, useState } from "react";
import type { Question } from "../../lib/code-map";

type Asked = { code: string };
const LASTS = 60_000;
const answers = new Map<string, { at: number; body: Promise<unknown> }>();

async function read(address: string): Promise<unknown> {
  const response = await fetch(address);
  // The session ended: the page itself takes the person to sign in.
  if (response.redirected) {
    window.location.reload();
    throw { code: "SIGNED_OUT" } satisfies Asked;
  }
  const body = (await response.json().catch(() => ({}))) as Partial<Asked>;
  if (!response.ok)
    throw { code: body.code ?? "REQUEST_FAILED" } satisfies Asked;
  return body;
}

function ask(address: string): Promise<unknown> {
  const known = answers.get(address);
  if (known && Date.now() - known.at < LASTS) return known.body;
  const body = read(address);
  answers.set(address, { at: Date.now(), body });
  body.catch(() => answers.delete(address));
  return body;
}

export interface Reply<Data> {
  /** The last answer; the one before it while a new one is on its way. */
  data: Data | null;
  problem: string | null;
  waiting: boolean;
}

/** One question to the map; asking the same again soon costs nothing. */
export function useAnswer<Data>(
  project: string,
  question: Question,
  values: Readonly<Record<string, string | readonly string[]>> | null,
): Reply<Data> {
  const params = new URLSearchParams({ proyecto: project, pregunta: question });
  for (const [name, value] of Object.entries(values ?? {}))
    for (const one of [value].flat()) params.append(name, one);
  const address = values ? `/api/code?${params}` : null;
  const [state, setState] = useState<{
    address: string | null;
    data: Data | null;
    problem: string | null;
  }>({ address: null, data: null, problem: null });

  useEffect(() => {
    if (!address) return;
    let current = true;
    ask(address).then(
      (data) =>
        current && setState({ address, data: data as Data, problem: null }),
      (error: Partial<Asked>) =>
        current &&
        setState({
          address,
          data: null,
          problem: error.code ?? "REQUEST_FAILED",
        }),
    );
    return () => {
      current = false;
    };
  }, [address]);

  return address
    ? {
        data: state.data,
        problem: state.address === address ? state.problem : null,
        waiting: state.address !== address,
      }
    : { data: null, problem: null, waiting: false };
}
