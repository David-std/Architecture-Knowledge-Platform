// Writes `.env` from the example, with secrets of this installation. It never
// touches one that exists.
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const file = process.argv[2] ?? ".env";
if (existsSync(file)) {
  console.log(`${file} already exists; it was left as it is.`);
  process.exit(0);
}
const secret = () => randomBytes(32).toString("hex");
let text = readFileSync(".env.example", "utf8");
for (const name of [
  "AKP_API_TOKEN",
  "AKP_EXTRACTOR_TOKEN",
  "AKP_CREDENTIALS_KEY",
]) {
  const line = new RegExp(`^${name}=.*$`, "mu");
  if (!line.test(text)) throw new Error(`.env.example has no ${name}`);
  text = text.replace(line, `${name}=${secret()}`);
}
writeFileSync(file, text, { mode: 0o600 });
console.log(`${file} written, with its own secrets. Keep it out of Git.`);
