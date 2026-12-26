/** The settings of an installation: `.env`, written from `.env.example`. */
import { randomBytes } from "node:crypto";

/** Those of which each installation makes its own. */
const SECRETS = ["AKP_API_TOKEN", "AKP_EXTRACTOR_TOKEN", "AKP_CREDENTIALS_KEY"];
const secret = () => randomBytes(32).toString("hex");

/** The example with secrets of its own. */
export function newSettings(example) {
  let text = example;
  for (const name of SECRETS) {
    const line = new RegExp(`^${name}=.*$`, "mu");
    if (!line.test(text)) throw new Error(`.env.example has no ${name}`);
    text = text.replace(line, `${name}=${secret()}`);
  }
  return text;
}

/**
 * What the example sets and `.env` has never heard of, added at its end.
 * Nothing that is there changes, and one taken out on purpose stays out if it
 * is left as a comment.
 */
export function withNewSettings(current, example) {
  const known = new Set(
    [
      ...current.matchAll(/^\s*#?\s*(?:export\s+)?([A-Z][A-Z0-9_]*)\s*=/gmu),
    ].map(([, name]) => name),
  );
  const lines = [...example.matchAll(/^([A-Z][A-Z0-9_]*)=(.*)$/gmu)]
    .filter(([, name]) => !known.has(name))
    .map(([, name, value]) => [
      name,
      SECRETS.includes(name) ? secret() : value.trimEnd(),
    ]);
  if (!lines.length) return { text: current, added: [] };
  return {
    text: `${current.trimEnd()}\n\n# Added by pnpm akp:update; .env.example says what each one is.\n${lines
      .map(([name, value]) => `${name}=${value}`)
      .join("\n")}\n`,
    // Names only: a value may be a secret.
    added: lines.map(([name]) => name),
  };
}
