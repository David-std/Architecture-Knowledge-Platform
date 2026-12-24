/** A point of the drawing and how much room it takes. */
export interface Star {
  id: string;
  x: number;
  y: number;
  radius: number;
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));
const ROUNDS = 260;

/**
 * Places elements so that related ones end up close: every two push each
 * other away and every relation pulls. It has no chance in it, so the same
 * relations are always drawn the same. `sizes` goes from most to least.
 */
export function constellation(
  sizes: ReadonlyArray<{ id: string; radius: number }>,
  links: ReadonlyArray<{ from: string; to: string }>,
  view: { width: number; height: number },
): Star[] {
  const stars = sizes.map(({ id, radius }, index) => {
    const away = 26 * Math.sqrt(index + 0.5);
    return {
      id,
      radius,
      x: Math.cos(index * GOLDEN) * away,
      y: Math.sin(index * GOLDEN) * away,
    };
  });
  const at = new Map(stars.map((star, index) => [star.id, index]));
  const pulls = links.flatMap(({ from, to }) => {
    const [a, b] = [at.get(from), at.get(to)];
    return a === undefined || b === undefined || a === b ? [] : [[a, b]];
  }) as Array<[number, number]>;
  const pulled = stars.map(() => 0);
  for (const [a, b] of pulls) {
    pulled[a]! += 1;
    pulled[b]! += 1;
  }
  const wide = view.width / view.height;
  for (let round = 0; round < ROUNDS; round += 1) {
    const heat = 14 * (1 - round / ROUNDS) + 0.4;
    const move = stars.map(({ x, y }) => ({
      // Towards the middle, less across than down: the drawing is wide.
      x: (-x * 0.03) / wide,
      y: -y * 0.03 * wide,
    }));
    for (let a = 0; a < stars.length; a += 1)
      for (let b = a + 1; b < stars.length; b += 1) {
        const [one, other] = [stars[a]!, stars[b]!];
        const x = one.x - other.x || 0.1;
        const y = one.y - other.y || 0.1;
        const apart = Math.hypot(x, y);
        const least = one.radius + other.radius + 14;
        const push = 1500 / (apart * apart) + Math.max(0, least - apart) * 0.5;
        move[a]!.x += (x / apart) * push;
        move[a]!.y += (y / apart) * push;
        move[b]!.x -= (x / apart) * push;
        move[b]!.y -= (y / apart) * push;
      }
    for (const [a, b] of pulls) {
      const [one, other] = [stars[a]!, stars[b]!];
      const x = other.x - one.x;
      const y = other.y - one.y;
      const apart = Math.hypot(x, y) || 1;
      // What has many relations is not dragged by each one of them.
      const pull =
        ((apart - 58) * 0.3) / Math.min(pulled[a]!, pulled[b]!) ** 0.5;
      move[a]!.x += (x / apart) * pull;
      move[a]!.y += (y / apart) * pull;
      move[b]!.x -= (x / apart) * pull;
      move[b]!.y -= (y / apart) * pull;
    }
    stars.forEach((star, index) => {
      const { x, y } = move[index]!;
      const far = Math.hypot(x, y) || 1;
      star.x += (x / far) * Math.min(far, heat);
      star.y += (y / far) * Math.min(far, heat);
    });
  }
  if (!stars.length) return stars;
  // As big as fits, with room for the names below each point.
  const edge = (side: "x" | "y", way: 1 | -1) =>
    Math.max(...stars.map((star) => way * star[side] + star.radius));
  const [left, right, top, bottom] = [
    edge("x", -1),
    edge("x", 1),
    edge("y", -1),
    edge("y", 1),
  ];
  const scale = Math.min(
    1.6,
    (view.width - 130) / (left + right),
    (view.height - 90) / (top + bottom),
  );
  return stars.map((star) => ({
    ...star,
    x: view.width / 2 + (star.x - (right - left) / 2) * scale,
    y: view.height / 2 - 6 + (star.y - (bottom - top) / 2) * scale,
  }));
}

/** "index.ts" says nothing on its own: "retrieval/index.ts". */
export function distinctName(title: string, path?: string | null): string {
  if (!path || !/^(?:index|main|mod|page|route|__init__)\.\w+$/u.test(title))
    return title;
  const folder = path
    .split("/")
    .slice(0, -1)
    .filter((part) => !["src", "lib"].includes(part))
    .at(-1);
  return folder ? `${folder}/${title}` : title;
}

/** Which names can be written without one falling on another, in order. */
export function namesThatFit(
  names: ReadonlyArray<{ id: string; x: number; y: number; text: string }>,
  letter = 6.6,
): Set<string> {
  const written: Array<{ x: number; y: number; half: number }> = [];
  const fit = new Set<string>();
  for (const { id, x, y, text } of names) {
    const half = (text.length * letter) / 2;
    if (
      written.some(
        (one) =>
          Math.abs(one.x - x) < one.half + half + 6 && Math.abs(one.y - y) < 14,
      )
    )
      continue;
    written.push({ x, y, half });
    fit.add(id);
  }
  return fit;
}
