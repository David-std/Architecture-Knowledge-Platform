// Writes `.env` from the example, with secrets of this installation. It never
// touches one that exists.
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { newSettings } from "./settings.mjs";

const file = process.argv[2] ?? ".env";
if (existsSync(file)) {
  console.log(`${file} already exists; it was left as it is.`);
  process.exit(0);
}
writeFileSync(file, newSettings(readFileSync(".env.example", "utf8")), {
  mode: 0o600,
});
console.log(`${file} written, with its own secrets. Keep it out of Git.`);
