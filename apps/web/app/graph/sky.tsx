"use client";
import { t } from "../../lib/i18n";

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { relationLabel } from "../../lib/knowledge-words";
import {
  FAMILIES,
  degreeOf,
  familyOf,
  namesThatFit,
  relationsOf,
  type Family,
  type WholeGraph,
} from "../../lib/whole-graph";
import { Help } from "../components/help";
import { Icon } from "../components/icons";

const COLOURS: Readonly<Record<Family, string>> = {
  document: "#a83a16",
  entity: "#6b5a86",
  file: "#231f1b",
  function: "#d99a35",
  class: "#6f7b66",
  test: "#b9a88f",
  other: "#94826b",
};
const FAMILY_NAMES = (): Readonly<Record<Family, string>> => ({
  document: t("Documentos"),
  entity: t("Conceptos"),
  file: t("Archivos"),
  function: t("Funciones"),
  class: t("Clases e interfaces"),
  test: t("Pruebas"),
  other: t("Otros"),
});
const NAMES = 90;
const PADDING = 40;
const LETTERS = '500 12px "Plus Jakarta Sans", system-ui, sans-serif';
const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));
export const short = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;

interface View {
  x: number;
  y: number;
  scale: number;
}
interface Places {
  x: Float32Array;
  y: Float32Array;
}

/**
 * Every element as a point, bigger the more relations it has and by colour
 * what it is. The closer one gets, the more names there are. Pointing at one
 * lights what it touches; choosing it keeps it lit.
 */
export function Sky({
  choice,
  corner,
  graph,
  shown,
  seen,
  selected,
  onSelect,
  onEnter,
}: {
  /** What to look at, over the drawing. */
  choice: ReactNode;
  /** Over the names of the colours, at the bottom left. */
  corner: ReactNode;
  graph: WholeGraph;
  /** Which elements and relations the filters leave, by their place. */
  shown: Uint8Array;
  seen: Uint8Array;
  selected: number | null;
  onSelect: (at: number | null) => void;
  onEnter: (at: number) => void;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const under = useRef<HTMLCanvasElement>(null);
  const over = useRef<HTMLCanvasElement>(null);
  const [size, setSize] = useState({ width: 0, height: 0 });
  const [places, setPlaces] = useState<Places | null>(null);
  const [settled, setSettled] = useState(false);
  const [view, setView] = useState<View | null>(null);
  const [pointed, setPointed] = useState<number | null>(null);
  const [family, setFamily] = useState<Family | null>(null);
  const drag = useRef<{ x: number; y: number; far: boolean } | null>(null);
  const inside = useRef(false);

  const [first] = useState(shown);
  const { radii, families, order } = useMemo(() => {
    const count = graph.nodes.length;
    // Among a few, each one can be seen; among thousands, only the main ones.
    const least = first.reduce((sum, one) => sum + one, 0) < 1500 ? 5 : 2.6;
    const radii = new Float32Array(count);
    for (let at = 0; at < count; at += 1)
      radii[at] = clamp(2.2 + Math.sqrt(degreeOf(graph, at)) * 1.15, least, 30);
    return {
      radii,
      families: graph.nodes.map(familyOf),
      order: graph.nodes
        .map(({ at }) => at)
        .sort((one, other) => degreeOf(graph, other) - degreeOf(graph, one)),
    };
  }, [first, graph]);

  useEffect(() => {
    // @ts-expect-error The bundler reads this address and packs the worker.
    const worker = new Worker(new URL("./forces-worker.ts", import.meta.url), {
      type: "module",
    });
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    // Only what there was to look at when it opened: it has its own drawing.
    const own = graph.nodes.filter(({ at }) => first[at]);
    const place = new Int32Array(graph.nodes.length).fill(-1);
    own.forEach(({ at }, index) => (place[at] = index));
    worker.onmessage = ({ data }: MessageEvent<Places & { done: boolean }>) => {
      if (data.done || !still) {
        const x = new Float32Array(graph.nodes.length);
        const y = new Float32Array(graph.nodes.length);
        own.forEach(({ at }, index) => {
          x[at] = data.x[index]!;
          y[at] = data.y[index]!;
        });
        setPlaces({ x, y });
      }
      if (data.done) setSettled(true);
    };
    const groups = new Map<string, number>();
    const links: number[] = [];
    graph.from.forEach((from, index) => {
      const [one, other] = [place[from]!, place[graph.to[index]!]!];
      if (one >= 0 && other >= 0) links.push(one, other);
    });
    worker.postMessage({
      radii: Float32Array.from(own, ({ at }) => radii[at]!),
      links: Int32Array.from(links),
      groups: Int32Array.from(own, ({ path, source }) => {
        const key =
          source === "FEDERATED"
            ? (path?.split("/").slice(0, 4).join("/") ?? "")
            : source;
        const known = groups.get(key) ?? groups.size;
        groups.set(key, known);
        return known;
      }),
    });
    return () => worker.terminate();
  }, [first, graph, radii]);

  useLayoutEffect(() => {
    const element = frame.current!;
    const measure = () =>
      setSize({ width: element.clientWidth, height: element.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const whole = useMemo<View>(() => {
    if (!places || !size.width) return { x: 0, y: 0, scale: 1 };
    // The few that end up far away do not make the rest small.
    const edges = (values: Float32Array) => {
      const sorted = values.filter((_, at) => shown[at]).sort();
      const skip = Math.floor(sorted.length * 0.004);
      return [
        sorted[skip] ?? 0,
        sorted[sorted.length - 1 - skip] ?? 0,
      ] as const;
    };
    const [left, right] = edges(places.x);
    const [top, bottom] = edges(places.y);
    const scale = clamp(
      Math.min(
        (size.width - PADDING * 2) / (right - left + 60),
        (size.height - PADDING * 2.4) / (bottom - top + 60),
      ),
      0.02,
      2,
    );
    return {
      scale,
      x: size.width / 2 - ((left + right) / 2) * scale,
      y: size.height / 2 - 8 - ((top + bottom) / 2) * scale,
    };
  }, [places, shown, size]);
  // Other elements to look at are seen whole first.
  const [last, setLast] = useState(shown);
  if (last !== shown) {
    setLast(shown);
    setView(null);
  }
  // Until someone moves it, the drawing keeps fitting while it settles.
  const now = view ?? whole;

  const lit = pointed ?? selected;
  const touched = useMemo(() => {
    const found = new Set<number>();
    if (lit !== null)
      for (const relation of relationsOf(graph, lit))
        if (seen[relation])
          found.add(
            graph.from[relation] === lit
              ? graph.to[relation]!
              : graph.from[relation]!,
          );
    return found;
  }, [graph, lit, seen]);

  /** Points shrink less than the space between them, to be seen from afar. */
  const drawnRadius = useCallback(
    (at: number, scale: number) =>
      Math.max(0.7, radii[at]! * clamp(scale ** 0.72, 0.1, 2.4)),
    [radii],
  );

  const paper = (canvas: HTMLCanvasElement | null) => {
    if (!canvas || !size.width) return null;
    const dense = Math.min(window.devicePixelRatio || 1, 2);
    if (
      canvas.width !== Math.round(size.width * dense) ||
      canvas.height !== Math.round(size.height * dense)
    ) {
      canvas.width = Math.round(size.width * dense);
      canvas.height = Math.round(size.height * dense);
    }
    const pen = canvas.getContext("2d")!;
    pen.setTransform(dense, 0, 0, dense, 0, 0);
    pen.clearRect(0, 0, size.width, size.height);
    return pen;
  };

  const names = (
    pen: CanvasRenderingContext2D,
    wanted: Iterable<number>,
    most: number,
  ) => {
    pen.font = LETTERS;
    const listed: Array<{
      id: number;
      x: number;
      y: number;
      width: number;
      text: string;
    }> = [];
    for (const at of wanted) {
      if (listed.length >= most * 3) break;
      const x = places!.x[at]! * now.scale + now.x;
      const y =
        places!.y[at]! * now.scale + now.y + drawnRadius(at, now.scale) + 13;
      if (x < 0 || x > size.width || y < 12 || y > size.height - 44) continue;
      const text = short(graph.nodes[at]!.title, 30);
      listed.push({ id: at, x, y, width: pen.measureText(text).width, text });
    }
    const fit = namesThatFit(listed);
    pen.textAlign = "center";
    pen.lineJoin = "round";
    pen.lineWidth = 4;
    let written = 0;
    for (const { id, x, y, text } of listed) {
      if (!fit.has(id) || written >= most) continue;
      written += 1;
      pen.strokeStyle = "rgba(253, 252, 250, 0.92)";
      pen.strokeText(text, x, y);
      pen.fillStyle = "#1f1b18";
      pen.fillText(text, x, y);
    }
  };

  const points = (
    pen: CanvasRenderingContext2D,
    wanted: Iterable<number>,
    edge: boolean,
  ) => {
    const batches = new Map<Family, number[]>();
    for (const at of wanted) {
      const batch = batches.get(families[at]!) ?? [];
      batches.set(families[at]!, batch);
      batch.push(at);
    }
    for (const one of FAMILIES) {
      const batch = batches.get(one);
      if (!batch) continue;
      pen.beginPath();
      for (const at of batch) {
        const x = places!.x[at]! * now.scale + now.x;
        const y = places!.y[at]! * now.scale + now.y;
        const radius = drawnRadius(at, now.scale);
        if (
          x < -radius ||
          y < -radius ||
          x > size.width + radius ||
          y > size.height + radius
        )
          continue;
        pen.moveTo(x + radius, y);
        pen.arc(x, y, radius, 0, Math.PI * 2);
      }
      pen.fillStyle = COLOURS[one];
      pen.fill();
      if (edge) {
        pen.strokeStyle = "#ffffff";
        pen.lineWidth = 1.2;
        pen.stroke();
      }
    }
  };

  // Everything there is. It is drawn again only when it moves or changes.
  useEffect(() => {
    const pen = paper(under.current);
    if (!pen || !places) return;
    const { x, y } = places;
    let drawn = 0;
    pen.beginPath();
    for (let index = 0; index < graph.from.length; index += 1) {
      if (!seen[index]) continue;
      drawn += 1;
      const [a, b] = [graph.from[index]!, graph.to[index]!];
      const [ax, ay] = [x[a]! * now.scale + now.x, y[a]! * now.scale + now.y];
      const [bx, by] = [x[b]! * now.scale + now.x, y[b]! * now.scale + now.y];
      if (
        (ax < 0 && bx < 0) ||
        (ay < 0 && by < 0) ||
        (ax > size.width && bx > size.width) ||
        (ay > size.height && by > size.height)
      )
        continue;
      pen.moveTo(ax, ay);
      pen.lineTo(bx, by);
    }
    // The more there are, the fainter each: together they still read.
    pen.strokeStyle = `rgba(120, 104, 82, ${clamp(
      (13 / Math.sqrt(drawn + 1)) * (0.7 + now.scale),
      0.055,
      0.42,
    )})`;
    pen.lineWidth = clamp(now.scale, 0.5, 1.2);
    pen.stroke();
    const visible = order.filter((at) => shown[at]);
    // The biggest last would cover the rest: from small to big, thin rims.
    points(pen, [...visible].reverse(), now.scale > 0.35);
    names(pen, visible, NAMES);
    // Pointing at something does not change this sheet, only the one above.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graph, places, seen, shown, size, now.x, now.y, now.scale]);

  // What is lit, over the rest seen as through paper.
  useEffect(() => {
    const pen = paper(over.current);
    if (!pen || !places || (lit === null && !family)) return;
    pen.fillStyle = "rgba(251, 249, 245, 0.84)";
    pen.fillRect(0, 0, size.width, size.height);
    if (lit === null) {
      const same = order.filter((at) => shown[at] && families[at] === family);
      points(pen, [...same].reverse(), now.scale > 0.35);
      names(pen, same, NAMES);
      return;
    }
    const { x, y } = places;
    const end = (at: number): [number, number] => [
      x[at]! * now.scale + now.x,
      y[at]! * now.scale + now.y,
    ];
    for (const outward of [false, true]) {
      pen.beginPath();
      for (const relation of relationsOf(graph, lit)) {
        if (!seen[relation] || (graph.from[relation] === lit) !== outward)
          continue;
        const [ax, ay] = end(lit);
        const [bx, by] = end(
          outward ? graph.to[relation]! : graph.from[relation]!,
        );
        pen.moveTo(ax, ay);
        pen.quadraticCurveTo(
          (ax + bx) / 2 - (by - ay) * 0.1,
          (ay + by) / 2 + (bx - ax) * 0.1,
          bx,
          by,
        );
      }
      pen.strokeStyle = outward ? "#a83a16" : "rgba(31, 27, 24, 0.5)";
      pen.lineWidth = touched.size > 200 ? 0.7 : 1.4;
      pen.stroke();
    }
    const near = order.filter((at) => touched.has(at) && at !== lit);
    points(pen, [...near].reverse(), true);
    const [mx, my] = end(lit);
    pen.beginPath();
    pen.arc(mx, my, drawnRadius(lit, now.scale) + 6, 0, Math.PI * 2);
    pen.strokeStyle = "#a83a16";
    pen.lineWidth = 2;
    pen.stroke();
    points(pen, [lit], true);
    if (selected !== null && selected !== lit) {
      // The chosen one stays marked while others are looked at.
      const [sx, sy] = end(selected);
      points(pen, [selected], true);
      pen.beginPath();
      pen.arc(sx, sy, drawnRadius(selected, now.scale) + 6, 0, Math.PI * 2);
      pen.strokeStyle = "#a83a16";
      pen.lineWidth = 2;
      pen.stroke();
    }
    names(
      pen,
      [...new Set([lit, ...(selected === null ? [] : [selected]), ...near])],
      NAMES,
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    graph,
    places,
    seen,
    shown,
    size,
    now.x,
    now.y,
    now.scale,
    lit,
    selected,
    family,
  ]);

  const nearest = (x: number, y: number): number | null => {
    if (!places) return null;
    let best: number | null = null;
    let least = Infinity;
    for (let at = 0; at < radii.length; at += 1) {
      if (!shown[at]) continue;
      const apart = Math.hypot(
        places.x[at]! * now.scale + now.x - x,
        places.y[at]! * now.scale + now.y - y,
      );
      const reach = Math.max(drawnRadius(at, now.scale) + 3, 8);
      if (apart < reach && apart - reach < least) {
        least = apart - reach;
        best = at;
      }
    }
    return best;
  };
  const move = (next: View) => {
    setView(next);
  };
  const zoom = (by: number, x = size.width / 2, y = size.height / 2) => {
    const scale = clamp(now.scale * by, 0.02, 8);
    const ratio = scale / now.scale;
    move({ scale, x: x - (x - now.x) * ratio, y: y - (y - now.y) * ratio });
  };
  const zoomed = useRef(zoom);
  useEffect(() => {
    zoomed.current = zoom;
  });
  // The wheel moves the page until someone starts using the drawing.
  useEffect(() => {
    const element = frame.current!;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !inside.current) return;
      event.preventDefault();
      const at = element.getBoundingClientRect();
      const lines = event.deltaMode === 1 ? 16 : 1;
      zoomed.current(
        Math.exp(-clamp(event.deltaY * lines, -120, 120) * 0.0024),
        event.clientX - at.left,
        event.clientY - at.top,
      );
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);

  const card = (at: number, fixed: boolean) => {
    const node = graph.nodes[at]!;
    const kinds = new Map<string, number>();
    for (const relation of relationsOf(graph, at)) {
      if (!seen[relation]) continue;
      const word = relationLabel(graph.relations[graph.relation[relation]!]!);
      const key = graph.from[relation] === at ? `${word} →` : `← ${word}`;
      kinds.set(key, (kinds.get(key) ?? 0) + 1);
    }
    return (
      <div className={fixed ? "stars-said is-fixed" : "stars-said"}>
        <strong>{node.title}</strong>
        {node.repository ? <span>{node.repository}</span> : null}
        {node.path && node.path !== node.title ? (
          <span>{short(node.path.split("/").slice(-3).join("/"), 44)}</span>
        ) : null}
        <ul>
          {[...kinds]
            .sort((left, right) => right[1] - left[1])
            .map(([kind, count]) => (
              <li key={kind}>
                {kind} <b>{count}</b>
              </li>
            ))}
        </ul>
        {fixed ? (
          <div className="actions">
            <button
              type="button"
              className="button-primary"
              onClick={() => onEnter(at)}
            >
              {t("Ver de cerca")}
            </button>
            <button type="button" onClick={() => onSelect(null)}>
              {t("Soltar")}
            </button>
          </div>
        ) : null}
      </div>
    );
  };
  const present = new Set(families);

  return (
    <div className="stars">
      <div
        ref={frame}
        className={pointed === null ? "sky" : "sky is-over"}
        role="img"
        aria-label={t`Dibujo de ${graph.nodes.length} elementos y ${graph.from.length} relaciones. La lista de debajo tiene lo mismo.`}
        onPointerDown={(event) => {
          inside.current = true;
          drag.current = { x: event.clientX, y: event.clientY, far: false };
        }}
        onPointerMove={(event) => {
          const start = drag.current;
          const box = event.currentTarget.getBoundingClientRect();
          if (!start) {
            setPointed(
              nearest(event.clientX - box.left, event.clientY - box.top),
            );
            return;
          }
          const [x, y] = [event.clientX - start.x, event.clientY - start.y];
          if (!start.far && Math.hypot(x, y) < 8) return;
          if (!start.far)
            event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, y: event.clientY, far: true };
          move({ ...now, x: now.x + x, y: now.y + y });
        }}
        onPointerUp={() => {
          // Kept until the click that follows, which must not choose.
          window.setTimeout(() => (drag.current = null));
        }}
        onPointerCancel={() => (drag.current = null)}
        onPointerLeave={() => {
          inside.current = false;
          setPointed(null);
        }}
        onClick={(event) => {
          if (drag.current?.far) return;
          const box = event.currentTarget.getBoundingClientRect();
          onSelect(nearest(event.clientX - box.left, event.clientY - box.top));
        }}
        onDoubleClick={(event) => {
          const box = event.currentTarget.getBoundingClientRect();
          const at = nearest(event.clientX - box.left, event.clientY - box.top);
          if (at !== null) onEnter(at);
        }}
      >
        <canvas ref={under} />
        <canvas ref={over} />
      </div>
      <div className="stars-choice">
        {choice}
        {selected === null ? null : card(selected, true)}
        {pointed === null || pointed === selected ? null : card(pointed, false)}
      </div>
      <div className="code-controls">
        <button
          type="button"
          aria-label={t("Acercar el dibujo")}
          onClick={() => zoom(1.5)}
        >
          <Icon name="add" />
        </button>
        <button
          type="button"
          aria-label={t("Alejar el dibujo")}
          onClick={() => zoom(1 / 1.5)}
        >
          <Icon name="less" />
        </button>
        <button
          type="button"
          aria-label={t("Ver el dibujo entero")}
          onClick={() => {
            setView(null);
          }}
        >
          <Icon name="fit" />
        </button>
        <Help about={t("cómo se lee el dibujo")}>
          {t(
            "Cada punto es un documento, un concepto o una parte del código, más grande cuantas más relaciones tiene. Están todos: al acercarte aparecen más nombres. Pasa por encima para ver qué toca, pulsa para dejarlo fijo y dos veces para verlo de cerca. La rueda acerca después de pulsar en el dibujo.",
          )}
        </Help>
      </div>
      {settled ? null : (
        <p className="stars-placing" role="status">
          {t("Colocando…")}
        </p>
      )}
      <div className="stars-foot">
        {corner ? <div className="stars-corner">{corner}</div> : null}
        <ul aria-label={t("Colores")}>
          {FAMILIES.filter((one) => present.has(one)).map((one) => (
            <li key={one}>
              <button
                type="button"
                aria-pressed={family === one}
                style={{ "--star": COLOURS[one] } as React.CSSProperties}
                onClick={() => setFamily(family === one ? null : one)}
              >
                {FAMILY_NAMES()[one]}
              </button>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
