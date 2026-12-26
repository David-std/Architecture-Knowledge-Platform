import assert from "node:assert/strict";
import { test } from "node:test";
import { newSettings, withNewSettings } from "./settings.mjs";

const example = `# What it is
AKP_API_TOKEN=change
AKP_EXTRACTOR_TOKEN=change
AKP_CREDENTIALS_KEY=
AKP_EMBEDDING_PROVIDER=local
AKP_WEB_PORT=3000
# AKP_OPTIONAL=1
`;

test("a new installation has secrets of its own", () => {
  const one = newSettings(example);
  assert.match(one, /^AKP_CREDENTIALS_KEY=[0-9a-f]{64}$/mu);
  assert.notEqual(one, newSettings(example));
});

test("an update adds what is new and changes nothing", () => {
  const current =
    "AKP_API_TOKEN=mine\nAKP_EXTRACTOR_TOKEN=mine\nAKP_WEB_PORT=4000\n";
  const { text, added } = withNewSettings(current, example);
  assert.deepEqual(added, ["AKP_CREDENTIALS_KEY", "AKP_EMBEDDING_PROVIDER"]);
  assert.ok(text.startsWith(current.trimEnd()));
  assert.match(text, /^AKP_CREDENTIALS_KEY=[0-9a-f]{64}$/mu);
  assert.match(text, /^AKP_EMBEDDING_PROVIDER=local$/mu);
  assert.deepEqual(withNewSettings(text, example), { text, added: [] });
});

test("one left as a comment is not brought back", () => {
  const { added } = withNewSettings(
    `${newSettings(example).replace("AKP_WEB_PORT=3000", "# AKP_WEB_PORT=3000")}`,
    example,
  );
  assert.deepEqual(added, []);
});
