// Next's standalone output does not include the client bundle or public files;
// they must sit next to the traced server or the Web loads without CSS and
// client JavaScript. Runs after `next build` from apps/web.
import { cpSync, existsSync } from "node:fs";
import path from "node:path";

const web = process.cwd();
const standalone = path.join(web, ".next", "standalone", "apps", "web");
if (!existsSync(path.join(standalone, "server.js"))) {
  throw new Error(`Standalone server not found under ${standalone}`);
}
cpSync(
  path.join(web, ".next", "static"),
  path.join(standalone, ".next", "static"),
  {
    recursive: true,
  },
);
if (existsSync(path.join(web, "public"))) {
  cpSync(path.join(web, "public"), path.join(standalone, "public"), {
    recursive: true,
  });
}
console.log("Copied static assets into the standalone server.");
