/**
 * Reads a new password for `akp-operator user set-password`. A password is
 * never taken from a command-line argument (it would land in shell history
 * and process listings): it comes from an interactive prompt with echo off,
 * typed twice, or from the first line of standard input when it is piped.
 */

export class PasswordInputError extends Error {}

/** The first line of a piped stream, without its line ending. */
export async function readPasswordFromStream(
  stream: AsyncIterable<Buffer | string>,
  maxBytes = 4096,
): Promise<string> {
  let collected = "";
  for await (const chunk of stream) {
    collected += typeof chunk === "string" ? chunk : chunk.toString("utf8");
    if (Buffer.byteLength(collected) > maxBytes)
      throw new PasswordInputError("Password input is too long.");
    if (/\r?\n/u.test(collected)) break;
  }
  const line = collected.split(/\r?\n/u, 1)[0] ?? "";
  if (!line) throw new PasswordInputError("No password on standard input.");
  return line;
}

interface RawInput extends NodeJS.ReadStream {
  setRawMode(mode: boolean): this;
}

/** Prompts on the terminal without echoing what is typed. */
export function promptHidden(
  prompt: string,
  input: RawInput = process.stdin as RawInput,
  output: NodeJS.WriteStream = process.stderr,
): Promise<string> {
  return new Promise((resolve, reject) => {
    output.write(prompt);
    let value = "";
    input.setRawMode(true);
    input.resume();
    input.setEncoding("utf8");
    const finish = (error?: Error) => {
      input.setRawMode(false);
      input.pause();
      input.removeListener("data", onData);
      output.write("\n");
      if (error) reject(error);
      else resolve(value);
    };
    const onData = (data: string) => {
      for (const character of data) {
        if (character === "\r" || character === "\n") return finish();
        if (character === "\u0003")
          return finish(new PasswordInputError("Cancelled."));
        if (character === "\u007f" || character === "\b") {
          value = [...value].slice(0, -1).join("");
          continue;
        }
        if (character >= " ") value += character;
      }
    };
    input.on("data", onData);
  });
}

/** Reads the new password from the terminal (twice) or from piped stdin. */
export async function readNewPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readPasswordFromStream(process.stdin);
  const first = await promptHidden("New password: ");
  const second = await promptHidden("Repeat the new password: ");
  if (first !== second)
    throw new PasswordInputError("The two passwords do not match.");
  return first;
}
