import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import path from "node:path";
import test from "node:test";

const require = createRequire(import.meta.url);
const minioRequire = createRequire(require.resolve("minio"));

test("patched legacy MinIO query-string uses fixed decoder without breaking CommonJS", () => {
  const minio = require("minio");
  assert.equal(typeof minio.Client, "function");
  const module = minioRequire("decode-uri-component");
  const decode = typeof module === "function" ? module : module.default;
  assert.equal(typeof decode, "function");
  const queryString = minioRequire("query-string");
  assert.deepEqual(
    Object.assign({}, queryString.parse("bucket=my-bucket&prefix=a%2Fb")),
    {
      bucket: "my-bucket",
      prefix: "a/b",
    },
  );
  assert.equal(queryString.parse("broken=%E0%A4%A").broken, "%E0%A4%A");
  assert.equal(
    queryString.stringify({ bucket: "my-bucket", prefix: "a/b" }),
    "bucket=my-bucket&prefix=a%2Fb",
  );
});

test("patched MinIO reads bucket notifications without stream-json", async () => {
  const reader = path.join(
    path.dirname(require.resolve("minio")),
    "notification.js",
  );
  assert.doesNotMatch(readFileSync(reader, "utf8"), /require\("stream-json/u);
  let asked = 0;
  const server = createServer((request, response) => {
    asked += 1;
    response.writeHead(200);
    // Cut in the middle of a document, as a network does.
    response.write('{"Records":[{"id":1},{"i');
    setTimeout(() => response.end('d":2}]}\n \n{"Records":null}\n'), 20);
  });
  await new Promise((ready) => server.listen(0, "127.0.0.1", ready));
  const minio = require("minio");
  const client = new minio.Client({
    endPoint: "127.0.0.1",
    port: server.address().port,
    useSSL: false,
    region: "us-east-1",
    accessKey: "test",
    secretKey: "test-only",
  });
  const listener = client.listenBucketNotification("bucket", "", "", [
    "s3:ObjectCreated:*",
  ]);
  const seen = [];
  await new Promise((done, fail) => {
    listener.on("error", fail);
    listener.on("notification", (record) => {
      seen.push(record.id);
      // The next round of polling proves that the first one ended.
      if (asked === 2 && seen.length === 4) done();
    });
  });
  listener.stop();
  server.closeAllConnections();
  server.close();
  assert.deepEqual(seen, [1, 2, 1, 2]);
});
