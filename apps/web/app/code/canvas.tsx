"use client";
import { t } from "../../lib/i18n";

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  between,
  layOutPlace,
  pathOf,
  type LayoutLink,
  type PlacedBox,
  type Point,
} from "../../lib/code-map-layout";
import { Help } from "../components/help";
import { Icon } from "../components/icons";

export type LineKind = "use" | "extends" | "implements";
export interface CanvasItem {
  id: string;
  width: number;
  height: number;
  outside?: boolean;
  /** The frame it goes in when the place is big. */
  group?: string;
  /** Said by a screen reader and shown on hover: the whole name. */
  label: string;
  className: string;
  content: ReactNode;
}
export interface CanvasLink extends LayoutLink {
  kind?: LineKind;
}

const LEAST = 0.04;
const MOST = 2.4;
/** Below this the names cannot be read, so a big place starts at its top. */
const READABLE = 0.82;
/** Seeing it whole is worth names a little smaller, down to here. */
const WHOLE = 0.7;
/** With more lines than this, those that leave the place can be hidden. */
const DENSE = 90;
/** Under this, the boxes of a frame are shapes and only its name is read. */
const READ_FROM = 0.42;
const PADDING = 20;
/** What is chosen does not stop under the buttons at the bottom. */
const CONTROLS = 78;
const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));

interface Seen {
  x: number;
  y: number;
  scale: number;
}

/**
 * A drawing to move around in: boxes that can be chosen and the lines between
 * them. Pointing at a box lights what it touches; choosing it keeps that lit
 * and sends the rest to the background. A box can be dragged to where it is
 * seen better, and its lines follow.
 */
export function Canvas({
  name,
  items,
  links,
  selected,
  help,
  onSelect,
  onEnter,
  nameOf = (group) => group,
  onFrame,
}: {
  name: string;
  items: readonly CanvasItem[];
  links: readonly CanvasLink[];
  selected: string | null;
  help: ReactNode;
  onSelect: (id: string | null) => void;
  onEnter?: ((id: string) => void) | undefined;
  /** What a frame is called. */
  nameOf?: (group: string) => string;
  /** Someone wants to see only what a frame holds. */
  onFrame?: ((group: string) => void) | undefined;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ width: number; height: number } | null>(
    null,
  );
  const [seen, setSeen] = useState<Seen>({ x: 0, y: 0, scale: 1 });
  const [moving, setMoving] = useState(false);
  const [every, setEvery] = useState(true);
  const [pointed, setPointed] = useState<string | null>(null);
  const drag = useRef<{
    x: number;
    y: number;
    from: Seen;
    far: boolean;
    /** The box being dragged, and where it was; without it, the drawing. */
    box: { id: string; x: number; y: number } | null;
  } | null>(null);
  /** Boxes someone moved, by where they are now. */
  const [moved, setMoved] = useState<Readonly<Record<string, Point>>>({});

  useLayoutEffect(() => {
    const element = frame.current!;
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // In steps, so that a scrollbar or a panel does not draw it all again.
  const wide = size
    ? Math.max(320, Math.floor((size.width - PADDING) / 60) * 60)
    : 0;
  const high = size
    ? Math.max(320, Math.floor((size.height - PADDING) / 60) * 60)
    : 0;
  const layout = useMemo(() => {
    if (!wide) return null;
    // A parent goes above its children, though it is the child that names it.
    const upward = new Set(
      links.filter(({ kind }) => kind && kind !== "use").map((link) => link),
    );
    const result = layOutPlace(
      items,
      links.map((link) =>
        upward.has(link) ? { ...link, from: link.to, to: link.from } : link,
      ),
      { view: { width: wide, height: high }, least: WHOLE, readable: READABLE },
    );
    return {
      ...result,
      links: result.links.map((placed) => {
        const { kind = "use" } = placed as CanvasLink;
        return kind === "use" || placed.far
          ? { ...placed, kind }
          : {
              ...placed,
              kind,
              from: placed.to,
              to: placed.from,
              points: [...placed.points].reverse(),
            };
      }),
      order: [...result.boxes].sort(
        (left, right) => left.row - right.row || left.x - right.x,
      ),
    };
  }, [items, links, wide, high]);

  const boxes = useMemo(
    () =>
      (layout?.order ?? []).map((box) =>
        moved[box.id] ? { ...box, ...moved[box.id] } : box,
      ),
    [layout, moved],
  );
  const placed = useMemo(
    () => new Map(boxes.map((box) => [box.id, box])),
    [boxes],
  );

  const framed = Boolean(layout?.frames.length);
  // From here its classes cannot be read: a click is for the whole frame.
  const distant = framed && seen.scale < READ_FROM;
  const fit = (asked: boolean): Seen => {
    // In frames, the whole is where one starts from.
    const whole = asked || framed;
    if (!layout || !size) return { x: 0, y: 0, scale: 1 };
    // Boxes that were moved can be outside of where they were drawn.
    const left = whole ? Math.min(0, ...boxes.map(({ x }) => x)) : 0;
    const top = whole ? Math.min(0, ...boxes.map(({ y }) => y)) : 0;
    const right = whole
      ? Math.max(layout.width, ...boxes.map((box) => box.x + box.width))
      : layout.width;
    const bottom = whole
      ? Math.max(layout.height, ...boxes.map((box) => box.y + box.height))
      : layout.height;
    const across = (size.width - PADDING * 2) / (right - left);
    const down = (size.height - PADDING * 2) / (bottom - top);
    const all = Math.min(across, down);
    const scale = clamp(
      all,
      whole ? LEAST : all >= WHOLE ? WHOLE : READABLE,
      1,
    );
    const [width, height] = [(right - left) * scale, (bottom - top) * scale];
    return {
      scale,
      x: (size.width - width) / 2 - left * scale,
      y:
        (height > size.height ? PADDING : (size.height - height) / 2) -
        top * scale,
    };
  };
  const drawn = useRef<typeof layout>(null);
  useLayoutEffect(() => {
    if (!layout || !size || drawn.current === layout) return;
    drawn.current = layout;
    setMoving(false);
    setMoved({});
    setSeen(fit(false));
  });

  const slide = (next: Seen | ((now: Seen) => Seen)) => {
    setMoving(true);
    setSeen(next);
  };
  const zoomed = (now: Seen, by: number, x: number, y: number): Seen => {
    const scale = clamp(now.scale * by, LEAST, MOST);
    const ratio = scale / now.scale;
    return { scale, x: x - (x - now.x) * ratio, y: y - (y - now.y) * ratio };
  };
  const zoom = (by: number) =>
    slide((now) => zoomed(now, by, size!.width / 2, size!.height / 2));

  // React listens to the wheel passively, and the page must not scroll too.
  useEffect(() => {
    const element = frame.current!;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const at = element.getBoundingClientRect();
      const lines = event.deltaMode === 1 ? 16 : 1;
      setMoving(false);
      setSeen((now) =>
        zoomed(
          now,
          Math.exp(-clamp(event.deltaY * lines, -120, 120) * 0.0016),
          event.clientX - at.left,
          event.clientY - at.top,
        ),
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  /** Moves only as much as it takes to see it whole. */
  const show = (box: PlacedBox) =>
    slide((now) => {
      if (!size) return now;
      const within = (
        start: number,
        length: number,
        offset: number,
        space: number,
        end = PADDING,
      ) => {
        const from = start * now.scale + offset;
        const to = from + length * now.scale;
        if (from < PADDING) return offset + PADDING - from;
        if (to > space - end) return offset + space - end - to;
        return offset;
      };
      return {
        ...now,
        x: within(box.x, box.width, now.x, size.width),
        y: within(box.y, box.height, now.y, size.height, CONTROLS),
      };
    });
  useEffect(() => {
    const box = selected ? placed.get(selected) : undefined;
    if (box) show(box);
    // Only when something else is chosen or drawn, not on every movement.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, layout]);

  // What was chosen stays lit while the pointer crosses other boxes.
  const focused = selected !== null && items.some(({ id }) => id === selected);
  const active =
    distant && !focused
      ? null
      : focused
        ? selected
        : (items.find(({ id }) => id === pointed)?.id ?? null);
  const uses = new Map<string, number>();
  const usedBy = new Map<string, number>();
  for (const link of links) {
    if (link.from === active) uses.set(link.to, link.uses);
    if (link.to === active) usedBy.set(link.from, link.uses);
  }
  const outside = new Set(
    items.filter((one) => one.outside).map(({ id }) => id),
  );
  const leaves = ({ from, to }: LayoutLink) =>
    outside.has(from) || outside.has(to);
  const leaving = links.length > DENSE ? links.filter(leaves).length : 0;
  const lineState = ({ from, to }: LayoutLink) =>
    !active
      ? ""
      : from === active
        ? "is-out"
        : to === active
          ? "is-in"
          : "is-dim";

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    const steps: Record<string, [number, number]> = {
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
    };
    const step = steps[event.key];
    if (step) {
      event.preventDefault();
      const at = (event.target as HTMLElement).dataset.id;
      const box = at ? placed.get(at) : undefined;
      if (!box) {
        slide((now) => ({
          ...now,
          x: now.x - step[0] * 80,
          y: now.y - step[1] * 80,
        }));
        return;
      }
      if (event.shiftKey) {
        setMoved((now) => ({
          ...now,
          [box.id]: { x: box.x + step[0] * 20, y: box.y + step[1] * 20 },
        }));
        return;
      }
      const next = nearest(box, boxes, step);
      if (next)
        frame.current
          ?.querySelector<HTMLElement>(`[data-id="${CSS.escape(next.id)}"]`)
          ?.focus({ preventScroll: true });
    } else if (event.key === "+") zoom(1.25);
    else if (event.key === "-") zoom(0.8);
    else if (event.key === "0") slide(fit(true));
    else if (event.key === "Escape") onSelect(null);
  }

  function onPointerMove(event: PointerEvent<HTMLDivElement>) {
    const start = drag.current;
    if (!start) return;
    const [x, y] = [event.clientX - start.x, event.clientY - start.y];
    if (!start.far) {
      if (Math.hypot(x, y) < 5) return;
      start.far = true;
      event.currentTarget.setPointerCapture(event.pointerId);
      setMoving(false);
    }
    const { box } = start;
    if (box)
      setMoved((now) => ({
        ...now,
        [box.id]: {
          x: box.x + x / start.from.scale,
          y: box.y + y / start.from.scale,
        },
      }));
    else setSeen({ ...start.from, x: start.from.x + x, y: start.from.y + y });
  }

  return (
    <div className="code-canvas">
      <div
        ref={frame}
        className="code-frame"
        role="group"
        aria-label={name}
        tabIndex={0}
        onKeyDown={onKeyDown}
        onPointerDown={(event) => {
          if (event.button !== 0) return;
          const id = (event.target as Element).closest<HTMLElement>("[data-id]")
            ?.dataset.id;
          const box = id ? placed.get(id) : undefined;
          drag.current = {
            x: event.clientX,
            y: event.clientY,
            from: seen,
            far: false,
            box: box ? { id: box.id, x: box.x, y: box.y } : null,
          };
        }}
        onPointerMove={onPointerMove}
        onPointerUp={() => {
          // Kept until the click that follows, which must not choose.
          window.setTimeout(() => (drag.current = null));
        }}
        onPointerCancel={() => (drag.current = null)}
        onClick={(event) => {
          if (drag.current?.far) return;
          const onBox = (event.target as Element).closest("[data-id]");
          if (onBox && !distant) return;
          const at = event.currentTarget.getBoundingClientRect();
          const x = (event.clientX - at.left - seen.x) / seen.scale;
          const y = (event.clientY - at.top - seen.y) / seen.scale;
          const frame = layout?.frames.find(
            (one) =>
              x >= one.x &&
              y >= one.y &&
              x <= one.x + one.width &&
              y <= one.y + one.height,
          );
          if (frame && onFrame) onFrame(frame.id);
          else if (!onBox) onSelect(null);
        }}
      >
        {layout ? (
          <div
            className={`code-plane${moving ? " is-moving" : ""}${focused ? " is-focused" : ""}${distant ? " is-far" : ""}${framed && onFrame ? " is-framed" : ""}`}
            style={{
              width: layout.width,
              height: layout.height,
              transform: `translate(${seen.x}px, ${seen.y}px) scale(${seen.scale})`,
            }}
          >
            {layout.frames.map((frame) => {
              const title = nameOf(frame.id);
              // Its name keeps its size on the screen while it fits; from
              // afar it fills the frame, whose boxes cannot be read.
              const room = (frame.width - 36) / (title.length * 0.6);
              return (
                <div
                  key={frame.id}
                  {...(distant && onFrame
                    ? {
                        role: "button",
                        tabIndex: 0,
                        "aria-label": t`Ver solo ${title}`,
                        onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
                          if (event.key !== "Enter" && event.key !== " ")
                            return;
                          event.preventDefault();
                          onFrame(frame.id);
                        },
                      }
                    : {})}
                  className={
                    distant ? "code-group-frame is-far" : "code-group-frame"
                  }
                  style={{
                    left: frame.x,
                    top: frame.y,
                    width: frame.width,
                    height: frame.height,
                  }}
                >
                  <span
                    style={{
                      fontSize: Math.min(
                        room,
                        distant
                          ? Math.min(17 / seen.scale, frame.height * 0.4)
                          : Math.min(24, 15 / seen.scale),
                      ),
                    }}
                  >
                    {title}
                  </span>
                </div>
              );
            })}
            <svg width={layout.width} height={layout.height} aria-hidden="true">
              <defs>
                {(["", "is-out", "is-in"] as const).map((state) => (
                  <marker
                    key={state}
                    id={`code-arrow${state}`}
                    className={state}
                    viewBox="0 0 10 10"
                    refX="9"
                    refY="5"
                    markerWidth="9"
                    markerHeight="9"
                    markerUnits="userSpaceOnUse"
                    orient="auto"
                  >
                    <path d="M0 1L9.5 5L0 9Z" />
                  </marker>
                ))}
                {(["", "is-out", "is-in"] as const).map((state) => (
                  <marker
                    key={state}
                    id={`code-parent${state}`}
                    className={`is-parent ${state}`}
                    viewBox="0 0 16 16"
                    refX="15"
                    refY="8"
                    markerWidth="16"
                    markerHeight="16"
                    markerUnits="userSpaceOnUse"
                    orient="auto"
                  >
                    <path d="M1 1.5L15 8L1 14.5Z" />
                  </marker>
                ))}
              </defs>
              {[...layout.links]
                .map((link) => ({ link, state: lineState(link) }))
                .filter(
                  ({ link, state }) =>
                    (!link.far || /out|in/u.test(state)) &&
                    (every ||
                      !leaving ||
                      !leaves(link) ||
                      /out|in/u.test(state)),
                )
                // The lit ones last, over the rest.
                .sort(
                  (left, right) =>
                    Number(/out|in/u.test(left.state)) -
                    Number(/out|in/u.test(right.state)),
                )
                .map(({ link, state }) => (
                  <path
                    key={`${link.from}\0${link.to}\0${link.kind}`}
                    className={`is-${link.kind} ${state}`}
                    d={
                      link.far || moved[link.from] || moved[link.to]
                        ? between(placed.get(link.from)!, placed.get(link.to)!)
                        : pathOf(link.points)
                    }
                    strokeWidth={
                      link.kind === "use"
                        ? clamp(0.9 + Math.log2(link.uses) * 0.3, 1, 3.6) +
                          (focused && state !== "is-dim" ? 0.8 : 0)
                        : 1.5
                    }
                    markerEnd={`url(#code-${link.kind === "use" ? "arrow" : "parent"}${state === "is-dim" ? "" : state})`}
                  />
                ))}
            </svg>
            {boxes.map((box) => {
              const item = box as PlacedBox & CanvasItem;
              const used = uses.get(box.id);
              const using = usedBy.get(box.id);
              const state =
                !active || box.id === active
                  ? ""
                  : used !== undefined
                    ? " is-out"
                    : using !== undefined
                      ? " is-in"
                      : " is-dim";
              return (
                <button
                  key={box.id}
                  type="button"
                  data-id={box.id}
                  title={item.label}
                  aria-label={item.label}
                  aria-pressed={box.id === selected}
                  className={`code-box ${item.className}${state}${moved[box.id] ? " is-moved" : ""}`}
                  style={{
                    left: box.x,
                    top: box.y,
                    width: box.width,
                    height: box.height,
                  }}
                  onPointerEnter={() => {
                    if (!drag.current) setPointed(box.id);
                  }}
                  onPointerLeave={() => setPointed(null)}
                  onFocus={(event) => {
                    if (event.currentTarget.matches(":focus-visible"))
                      show(box);
                  }}
                  onClick={(event) => {
                    if (drag.current?.far || distant) return;
                    // From the keyboard there is no double click.
                    if (event.detail === 0 && box.id === selected)
                      onEnter?.(box.id);
                    else onSelect(box.id);
                  }}
                  onDoubleClick={() => onEnter?.(box.id)}
                >
                  {item.content}
                  {state && !state.includes("dim") ? (
                    <span className="code-uses" aria-hidden="true">
                      {used ?? using}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>
        ) : null}
      </div>
      {leaving ? (
        <button
          type="button"
          className="code-more"
          aria-pressed={every}
          onClick={() => setEvery((shown) => !shown)}
        >
          {every
            ? t("Ocultar las conexiones con el exterior")
            : t`Ver las ${leaving} conexiones con el exterior`}
        </button>
      ) : null}
      <div className="code-controls">
        <button
          type="button"
          aria-label={t("Acercar el dibujo")}
          onClick={() => zoom(1.25)}
        >
          <Icon name="add" />
        </button>
        <button
          type="button"
          aria-label={t("Alejar el dibujo")}
          onClick={() => zoom(0.8)}
        >
          <Icon name="less" />
        </button>
        {Object.keys(moved).length ? (
          <button
            type="button"
            aria-label={t("Volver a ordenar los cuadros")}
            data-tip={t("Volver a ordenar")}
            onClick={() => setMoved({})}
          >
            <Icon name="undo" />
          </button>
        ) : null}
        <button
          type="button"
          aria-label={t("Ver el dibujo entero")}
          data-tip={t("Ver entero")}
          onClick={() => slide(fit(true))}
        >
          <Icon name="fit" />
        </button>
        <Help about={t("cómo se lee el dibujo")}>{help}</Help>
      </div>
    </div>
  );
}

/** The closest box to that side, better straight ahead than aslant. */
function nearest(
  from: PlacedBox,
  boxes: readonly PlacedBox[],
  [right, down]: readonly [number, number],
): PlacedBox | null {
  let best: { box: PlacedBox; cost: number } | null = null;
  for (const box of boxes) {
    const x = box.x + box.width / 2 - from.x - from.width / 2;
    const y = box.y - from.y;
    const ahead = x * right + y * down;
    if (box.id === from.id || ahead <= 1) continue;
    const cost = ahead + Math.abs(right ? y : x) * (right ? 6 : 2);
    if (!best || cost < best.cost) best = { box, cost };
  }
  return best?.box ?? null;
}
