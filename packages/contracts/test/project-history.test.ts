import { describe, expect, it } from "vitest";
import {
  conversationMarkdown,
  conversationReader,
  historyMarkdown,
  readConversation,
  withoutCredentials,
  type HistoryContent,
} from "../src/project-history.js";

const line = (value: unknown) => JSON.stringify(value);

describe("reading a conversation from a file", () => {
  it("takes what was said from a log and leaves out what the tools did", () => {
    const log = [
      line({ type: "summary", summary: "x" }),
      line({
        type: "user",
        timestamp: "2026-01-02T10:00:00Z",
        message: {
          role: "user",
          content:
            '<client-notice id="1">\nnot said\n</client-notice>Why is it slow?',
        },
      }),
      line({
        type: "assistant",
        message: {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "hidden" },
            { type: "text", text: "I will measure it." },
            { type: "tool_use", name: "run", input: { text: "secret" } },
          ],
        },
      }),
      line({
        type: "user",
        message: {
          role: "user",
          content: [{ type: "tool_result", content: "90 MB of output" }],
        },
      }),
      line({
        type: "assistant",
        message: {
          role: "assistant",
          content: [{ type: "text", text: "Done." }],
        },
      }),
      "half a line {",
    ].join("\n");
    const read = conversationReader();
    log.split("\n").forEach(read.line);
    expect(read.kept()).toBe(0);
    expect(read.end()).toEqual(readConversation(log));
    expect(readConversation(log)).toEqual([
      { by: "PERSON", at: "2026-01-02T10:00:00.000Z", text: "Why is it slow?" },
      { by: "AGENT", at: null, text: "I will measure it.\n\nDone." },
    ]);
  });

  it("takes a list of messages, alone or inside an object", () => {
    const messages = [
      { role: "user", content: "Hola" },
      { role: "system", content: "no" },
      { role: "assistant", content: "Hola, dime" },
    ];
    const expected = [
      { by: "PERSON", at: null, text: "Hola" },
      { by: "AGENT", at: null, text: "Hola, dime" },
    ];
    expect(readConversation(line(messages))).toEqual(expected);
    expect(readConversation(line({ messages }))).toEqual(expected);
    for (const file of [
      line(messages),
      JSON.stringify({ messages }, null, 2),
      line({ messages }),
    ]) {
      const read = conversationReader();
      file.split("\n").forEach(read.line);
      expect(read.end()).toEqual(expected);
    }
  });

  it("reads the shapes that different clients keep", () => {
    const expected = [
      { by: "PERSON", text: "Hola" },
      { by: "AGENT", text: "Dime" },
    ];
    const files = [
      // Each line with the message in its payload.
      [
        { type: "session_meta", payload: { cwd: "/x", id: "s-1" } },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "developer",
            content: [{ type: "input_text", text: "rules" }],
          },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "user",
            content: [
              {
                type: "input_text",
                text: "<client_context>x</client_context>",
              },
              { type: "input_text", text: "Hola" },
            ],
          },
        },
        {
          type: "response_item",
          payload: { type: "function_call", name: "x" },
        },
        {
          type: "response_item",
          payload: {
            type: "message",
            role: "assistant",
            content: [{ type: "output_text", text: "Dime" }],
          },
        },
      ]
        .map(line)
        .join("\n"),
      // A list with a sender, alone inside another list.
      line([
        {
          uuid: "s-2",
          name: "One",
          chat_messages: [
            { sender: "human", text: "Hola" },
            { sender: "assistant", text: "Dime" },
          ],
        },
      ]),
      // A tree.
      line({
        mapping: {
          b: {
            message: {
              author: { role: "assistant" },
              create_time: 1767348001,
              content: { content_type: "text", parts: ["Dime"] },
            },
          },
          root: { message: null },
          a: {
            message: {
              author: { role: "user" },
              create_time: 1767348000,
              content: { content_type: "text", parts: ["Hola"] },
            },
          },
        },
      }),
      // An agent that signs with its own name.
      line({
        messages: [
          { type: "user", content: "Hola" },
          { type: "info", content: "Switched model" },
          { type: "some-model", content: "Dime" },
        ],
      }),
    ];
    const sessions: Array<string | null> = [];
    for (const file of files) {
      const read = conversationReader();
      file.split("\n").forEach(read.line);
      sessions.push(read.session());
      expect(read.end()).toMatchObject(expected);
      expect(readConversation(file)).toHaveLength(2);
    }
    expect(sessions).toEqual(["s-1", "s-2", null, null]);
  });

  it("reads again what it exported, in both languages", () => {
    const messages = [
      {
        by: "PERSON" as const,
        at: "2026-01-02T10:00:00.000Z",
        text: "Look:\n\n```md\n## Agente\n```",
      },
      { by: "AGENT" as const, at: null, text: "Seen.\n\n## A heading of mine" },
    ];
    for (const language of ["es", "en"] as const)
      expect(
        readConversation(
          conversationMarkdown({ title: "One", messages }, language),
        ),
      ).toEqual(messages);
  });

  it("finds nothing in what is not a conversation", () => {
    expect(readConversation("just some notes")).toEqual([]);
    expect(readConversation("{}")).toEqual([]);
  });
});

describe("what leaves AKP", () => {
  it("carries no credentials and says how many lines were left out", () => {
    const token = `ghp_${"a1".repeat(20)}`;
    // In pieces, so that the check for secrets does not take it for one.
    const mark = (end: string) => `-----${end} ${"PRIVATE"} KEY-----`;
    const { text, removed } = withoutCredentials(
      `Before\nuse ${token}\nAfter\n${mark("BEGIN")}\nabc\n${mark("END")}`,
    );
    expect(text).toBe("Before\n[…]\nAfter\n[…]");
    expect(removed).toBe(2);
    expect(withoutCredentials("Nothing here")).toEqual({
      text: "Nothing here",
      removed: 0,
    });
  });

  it("reads well by itself, with what was left aside and who decided", () => {
    const content: HistoryContent = {
      asked: "Make search faster.",
      done: "The index was measured.",
      decisions: [
        {
          decision: "Keep one index",
          why: "Two gave the same.",
          decidedBy: "AGENT",
          leftAside: [{ option: "Two indexes", why: "Twice the disk" }],
        },
      ],
      references: [{ kind: "COMMIT", value: "abc1234" }],
    };
    const text = historyMarkdown(
      {
        title: "Search",
        happenedAt: "2026-01-02T10:00:00.000Z",
        writtenBy: "Ana",
        content,
      },
      "en",
    );
    expect(text).toContain("*2026-01-02 · Written by Ana · Not reviewed*");
    expect(text).toContain("### Keep one index");
    expect(text).toContain("*Taken by the assistant*");
    expect(text).toContain("- Two indexes: Twice the disk");
    expect(text).not.toContain("Still to do");
  });
});
