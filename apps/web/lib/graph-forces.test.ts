import { describe, expect, it } from "vitest";
import { Forces } from "./graph-forces";

/** Hubs with their own around them, as files hold functions. */
function clusters(hubs: number, each: number) {
  const count = hubs * (each + 1);
  const links: number[] = [];
  const groups = new Int32Array(count);
  for (let hub = 0; hub < hubs; hub += 1)
    for (let own = 1; own <= each; own += 1) {
      const at = hub * (each + 1);
      links.push(at, at + own);
      groups[at + own] = hub;
      groups[at] = hub;
    }
  return {
    radii: new Float32Array(count).fill(4),
    links: Int32Array.from(links),
    groups,
  };
}
const settle = (forces: Forces) => {
  while (forces.settling) forces.tick();
  return forces;
};

describe("Forces", () => {
  it("draws the same every time, everything somewhere", () => {
    const one = settle(new Forces(clusters(6, 20)));
    const other = settle(new Forces(clusters(6, 20)));
    expect([...one.x]).toEqual([...other.x]);
    expect([...one.x, ...one.y].every(Number.isFinite)).toBe(true);
  });

  it("keeps what is related closer than what is not", () => {
    const { x, y } = settle(new Forces(clusters(6, 20)));
    const apart = (a: number, b: number) =>
      Math.hypot(x[a]! - x[b]!, y[a]! - y[b]!);
    let [own, others] = [0, 0];
    for (let hub = 0; hub < 6; hub += 1)
      for (let one = 1; one <= 20; one += 1) {
        own += apart(hub * 21, hub * 21 + one);
        others += apart(((hub + 1) % 6) * 21, hub * 21 + one);
      }
    expect(own).toBeLessThan(others * 0.5);
  });

  it("does not hang on elements in the same place", () => {
    const forces = new Forces({
      radii: new Float32Array(3),
      links: new Int32Array(0),
      groups: new Int32Array(3),
    });
    forces.x.fill(5);
    forces.y.fill(5);
    forces.tick();
    expect(Number.isFinite(forces.x[0])).toBe(true);
  });

  it("takes twenty thousand elements at a usable pace", () => {
    const forces = new Forces(clusters(1000, 19));
    const start = performance.now();
    for (let round = 0; round < 5; round += 1) forces.tick();
    expect((performance.now() - start) / 5).toBeLessThan(600);
  });
});
