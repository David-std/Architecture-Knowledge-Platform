import { describe, expect, it } from "vitest";
import {
  isRoomSeed,
  readingRoom,
  readingRoomUrl,
  roomSeed,
} from "./reading-room";

describe("the reading room of a base", () => {
  it("is always the same for a base and differs between bases", () => {
    const bases = ["payments", "platform", "design", "people"];
    const drawn = bases.map((base) => readingRoom(roomSeed(base)));
    expect(new Set(drawn).size).toBe(bases.length);
    expect(readingRoom(roomSeed("payments"))).toBe(drawn[0]);
  });

  it("shows the hour outside in every room", () => {
    for (let seed = 1; seed < 60; seed += 1)
      expect(readingRoom(seed, "day")).not.toBe(readingRoom(seed, "night"));
  });

  it("is asked for with a number that the server accepts", () => {
    for (const base of ["", "payments", "ñandú 🙂", "x".repeat(400)])
      expect(
        isRoomSeed(
          new URL(readingRoomUrl("day", base), "http://x").searchParams.get(
            "sala",
          ),
        ),
      ).toBe(true);
    expect(isRoomSeed("0")).toBe(false);
    expect(isRoomSeed("1<svg")).toBe(false);
    expect(isRoomSeed(null)).toBe(false);
  });
});
