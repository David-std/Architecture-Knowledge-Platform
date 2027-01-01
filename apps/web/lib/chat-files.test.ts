import { expect, it } from "vitest";
import { severalIn } from "./chat-files";

const say = (content: string) => ({ messages: [{ role: "user", content }] });

it("tells apart the conversations of an export", () => {
  const found = severalIn(
    JSON.stringify([
      { title: " Pagos ", ...say("Hola") },
      { name: "Colas", chat_messages: [] },
      { mapping: {} },
      { settings: true },
    ]),
  );
  expect(found.map(({ title }) => title)).toEqual(["Pagos", "Colas", "3"]);
  expect(JSON.parse(found[0]!.text).messages[0].content).toBe("Hola");
});

it("leaves alone a file with one, or that is something else", () => {
  expect(severalIn(JSON.stringify([say("Hola")]))).toEqual([]);
  expect(severalIn(JSON.stringify([{ role: "user", content: "x" }]))).toEqual(
    [],
  );
  expect(severalIn('{"a":1}\n{"a":2}')).toEqual([]);
  expect(severalIn("# Notas")).toEqual([]);
});
