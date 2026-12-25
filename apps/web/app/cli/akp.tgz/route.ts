import { readFile } from "node:fs/promises";
import path from "node:path";

/** The command line of this very version: npm install -g <server>/cli/akp.tgz */
export async function GET(): Promise<Response> {
  // From the folder of the console, or from that of the whole workspace.
  const places = process.env.AKP_CLI_PACKAGE
    ? [process.env.AKP_CLI_PACKAGE]
    : ["../cli/dist", "apps/cli/dist"].map((folder) =>
        path.join(process.cwd(), folder, "akp-cli.tgz"),
      );
  for (const file of places)
    try {
      return new Response(new Uint8Array(await readFile(file)), {
        headers: {
          "content-type": "application/gzip",
          "cache-control": "no-cache",
        },
      });
    } catch {
      // The next place.
    }
  return new Response("The command line is not packaged in this server.", {
    status: 404,
  });
}
