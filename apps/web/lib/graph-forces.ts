/**
 * Where to draw thousands of related elements: every two push each other
 * away, every relation pulls, and all of it is drawn to the middle. What is
 * far away pushes as a group, which is what makes tens of thousands possible.
 * There is no chance in it: the same relations are always drawn the same.
 */
export interface Bodies {
  radii: Float32Array;
  /** From and to of each relation, one after the other. */
  links: Int32Array;
  /** Elements of one group start together, so that they end up together. */
  groups: Int32Array;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const FAR = 1.4;
const PUSH = 34;
const LEAF = -1;

export class Forces {
  readonly x: Float32Array;
  readonly y: Float32Array;
  readonly #vx: Float32Array;
  readonly #vy: Float32Array;
  readonly #count: number;
  readonly #degree: Float32Array;
  #heat = 1;
  // The squares of each round: children, how much is inside and where.
  #children = new Int32Array(0);
  #mass = new Float64Array(0);
  #cx = new Float64Array(0);
  #cy = new Float64Array(0);
  #body = new Int32Array(0);
  #squares = 0;

  constructor(readonly bodies: Bodies) {
    const { radii, links, groups } = bodies;
    this.#count = radii.length;
    this.x = new Float32Array(this.#count);
    this.y = new Float32Array(this.#count);
    this.#vx = new Float32Array(this.#count);
    this.#vy = new Float32Array(this.#count);
    this.#degree = new Float32Array(this.#count);
    for (const end of links) this.#degree[end]! += 1;
    const sizes = new Map<number, number>();
    for (const group of groups) sizes.set(group, (sizes.get(group) ?? 0) + 1);
    // Groups in a spiral, the biggest in the middle; inside, another one.
    const middle = new Map<number, [number, number]>();
    let taken = 0;
    let turn = 0;
    for (const [group, size] of [...sizes].sort((a, b) => b[1] - a[1])) {
      const away = turn === 0 ? 0 : 12 * Math.sqrt(taken + size / 2);
      middle.set(group, [
        Math.cos(turn * GOLDEN) * away,
        Math.sin(turn * GOLDEN) * away,
      ]);
      taken += size;
      turn += 1;
    }
    const placed = new Map<number, number>();
    for (let index = 0; index < this.#count; index += 1) {
      const group = groups[index]!;
      const order = placed.get(group) ?? 0;
      placed.set(group, order + 1);
      const [x, y] = middle.get(group)!;
      this.x[index] = x + Math.cos(order * GOLDEN) * 9 * Math.sqrt(order + 0.5);
      this.y[index] = y + Math.sin(order * GOLDEN) * 9 * Math.sqrt(order + 0.5);
    }
  }

  /** Still moving enough to be worth another round. */
  get settling(): boolean {
    return this.#heat > 0.02;
  }

  tick(): void {
    const { links, radii } = this.bodies;
    const [x, y, vx, vy] = [this.x, this.y, this.#vx, this.#vy];
    this.#heat *= 0.958;
    const heat = this.#heat;
    for (let at = 0; at < links.length; at += 2) {
      const a = links[at]!;
      const b = links[at + 1]!;
      const dx = x[b]! + vx[b]! - x[a]! - vx[a]! || 0.01;
      const dy = y[b]! + vy[b]! - y[a]! - vy[a]! || 0.01;
      const apart = Math.sqrt(dx * dx + dy * dy);
      const [one, other] = [this.#degree[a]!, this.#degree[b]!];
      const rest = 26 + radii[a]! + radii[b]!;
      // What has many relations is not dragged by each one of them.
      const pull = (((apart - rest) / apart) * heat) / Math.min(one, other);
      const share = one / (one + other);
      vx[b]! -= dx * pull * share;
      vy[b]! -= dy * pull * share;
      vx[a]! += dx * pull * (1 - share);
      vy[a]! += dy * pull * (1 - share);
    }
    this.#divide();
    this.#pushAll(heat);
    for (let index = 0; index < this.#count; index += 1) {
      // What nothing holds would otherwise leave for ever.
      const hold = this.#degree[index]! ? 0.05 : 0.09;
      vx[index]! -= x[index]! * hold * heat;
      vy[index]! -= y[index]! * hold * heat;
    }
    for (let index = 0; index < this.#count; index += 1) {
      vx[index]! *= 0.62;
      vy[index]! *= 0.62;
      x[index]! += vx[index]!;
      y[index]! += vy[index]!;
    }
  }

  #square(): number {
    const at = this.#squares;
    this.#squares += 1;
    if (at * 4 >= this.#children.length) {
      const room = Math.max(1024, at * 2);
      const grow = <T extends Float64Array | Int32Array>(old: T, next: T) => {
        next.set(old);
        return next;
      };
      this.#children = grow(this.#children, new Int32Array(room * 4));
      this.#mass = grow(this.#mass, new Float64Array(room));
      this.#cx = grow(this.#cx, new Float64Array(room));
      this.#cy = grow(this.#cy, new Float64Array(room));
      this.#body = grow(this.#body, new Int32Array(room));
    }
    this.#children.fill(0, at * 4, at * 4 + 4);
    this.#mass[at] = 0;
    this.#cx[at] = 0;
    this.#cy[at] = 0;
    this.#body[at] = LEAF;
    return at;
  }

  #left = 0;
  #top = 0;
  #side = 1;

  #divide(): void {
    const [x, y] = [this.x, this.y];
    let [left, right, top, bottom] = [Infinity, -Infinity, Infinity, -Infinity];
    for (let index = 0; index < this.#count; index += 1) {
      left = Math.min(left, x[index]!);
      right = Math.max(right, x[index]!);
      top = Math.min(top, y[index]!);
      bottom = Math.max(bottom, y[index]!);
    }
    this.#left = left;
    this.#top = top;
    this.#side = Math.max(right - left, bottom - top, 1) + 1;
    this.#squares = 0;
    this.#square();
    for (let index = 0; index < this.#count; index += 1) this.#put(index);
    for (let at = 0; at < this.#squares; at += 1) {
      this.#cx[at]! /= this.#mass[at] || 1;
      this.#cy[at]! /= this.#mass[at] || 1;
    }
  }

  #hold(square: number, body: number): void {
    this.#mass[square]! += 1;
    this.#cx[square]! += this.x[body]!;
    this.#cy[square]! += this.y[body]!;
  }

  #put(moving: number): void {
    let at = 0;
    let left = this.#left;
    let top = this.#top;
    let side = this.#side;
    let depth = 0;
    this.#hold(at, moving);
    // Two in the same spot would divide for ever: they share the square.
    for (; depth < 24; depth += 1) {
      const held = this.#body[at]!;
      const divided =
        this.#children[at * 4]! +
        this.#children[at * 4 + 1]! +
        this.#children[at * 4 + 2]! +
        this.#children[at * 4 + 3]!;
      if (held === LEAF && !divided) {
        this.#body[at] = moving;
        return;
      }
      side /= 2;
      const [middle, centre] = [left + side, top + side];
      if (held !== LEAF) {
        // The one that was alone here goes one level down.
        this.#body[at] = LEAF;
        const child = this.#square();
        this.#children[
          at * 4 +
            (this.x[held]! >= middle ? 1 : 0) +
            (this.y[held]! >= centre ? 2 : 0)
        ] = child;
        this.#body[child] = held;
        this.#hold(child, held);
      }
      const corner =
        (this.x[moving]! >= middle ? 1 : 0) +
        (this.y[moving]! >= centre ? 2 : 0);
      let child = this.#children[at * 4 + corner]!;
      if (!child) {
        child = this.#square();
        this.#children[at * 4 + corner] = child;
      }
      this.#hold(child, moving);
      if (corner & 1) left += side;
      if (corner & 2) top += side;
      at = child;
    }
  }

  readonly #stack = new Int32Array(4096);
  readonly #sides = new Float64Array(4096);

  /** Everything read many millions of times is at hand in a constant. */
  #pushAll(heat: number): void {
    const { x, y } = this;
    const [vx, vy, count] = [this.#vx, this.#vy, this.#count];
    const [children, mass, body] = [this.#children, this.#mass, this.#body];
    const [cx, cy, stack, sides] = [
      this.#cx,
      this.#cy,
      this.#stack,
      this.#sides,
    ];
    const whole = this.#side;
    for (let index = 0; index < count; index += 1) {
      const px = x[index]!;
      const py = y[index]!;
      let gx = 0;
      let gy = 0;
      let top = 1;
      stack[0] = 0;
      sides[0] = whole * whole;
      while (top > 0) {
        top -= 1;
        const at = stack[top]!;
        const area = sides[top]!;
        const dx = px - cx[at]!;
        const dy = py - cy[at]!;
        const square = dx * dx + dy * dy;
        const held = body[at]!;
        if (held !== LEAF || area < FAR * FAR * square) {
          if (held === index && mass[at] === 1) continue;
          const push = (PUSH * mass[at]! * heat) / (square < 30 ? 30 : square);
          gx += dx * push;
          gy += dy * push;
          continue;
        }
        const first = at * 4;
        for (let corner = first; corner < first + 4; corner += 1) {
          const child = children[corner]!;
          if (!child) continue;
          stack[top] = child;
          sides[top] = area / 4;
          top += 1;
        }
      }
      vx[index]! += gx;
      vy[index]! += gy;
    }
  }
}
