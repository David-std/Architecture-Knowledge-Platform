"use client";
import { t } from "../../lib/i18n";

import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as Pointer,
} from "react";
import { constellation, namesThatFit } from "../../lib/graph-layout";
import { relationLabel } from "../../lib/knowledge-words";
import { Help } from "../components/help";
import { Icon } from "../components/icons";
import type { GraphEdge, GraphNode } from "./graph-explorer";

/** More than these are a tangle; the list has all of them. */
const DRAWN = 90;
const NAMED = 24;
const WIDTH = 960;
const HEIGHT = 600;
const clamp = (value: number, least: number, most: number) =>
  Math.max(least, Math.min(most, value));
const short = (text: string, most: number) =>
  text.length > most ? `${text.slice(0, most - 1).trimEnd()}…` : text;

/** Families a person tells apart at a glance, not every kind there is. */
type Family = "document" | "file" | "function" | "class" | "test" | "other";
const familyOf = (node: GraphNode): Family => {
  if (node.nodeSource === "KNOWLEDGE") return "document";
  const kind = node.type.toUpperCase();
  if (kind === "FILE" || kind === "MODULE") return "file";
  if (kind === "FUNCTION" || kind === "METHOD") return "function";
  if (kind === "CLASS" || kind === "INTERFACE") return "class";
  return kind === "TEST" ? "test" : "other";
};
const FAMILIES = (): ReadonlyArray<readonly [Family, string]> => [
  ["document", t("Documentos")],
  ["file", t("Archivos")],
  ["function", t("Funciones")],
  ["class", t("Clases e interfaces")],
  ["test", t("Pruebas")],
  ["other", t("Otros")],
];

/**
 * The elements with most relations as points: bigger the more they have, by
 * colour what they are. Pointing at one lights what it touches and says what
 * it is; choosing it keeps it lit.
 */
export function Constellation({
  nodes,
  edges,
  selected,
  onSelect,
  onEnter,
}: {
  nodes: readonly GraphNode[];
  edges: readonly GraphEdge[];
  selected: string | null;
  onSelect: (id: string | null) => void;
  onEnter: (id: string) => void;
}) {
  const [pointed, setPointed] = useState<string | null>(null);
  const [family, setFamily] = useState<Family | null>(null);
  const [seen, setSeen] = useState({ x: 0, y: 0, scale: 1 });
  const drag = useRef<{ x: number; y: number; far: boolean } | null>(null);
  const frame = useRef<SVGSVGElement>(null);

  const drawing = useMemo(() => {
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const degree = new Map<string, number>();
    const pairs = new Map<string, { from: string; to: string }>();
    for (const { from, to } of edges) {
      if (from === to || !byId.has(from) || !byId.has(to)) continue;
      pairs.set(`${from}\0${to}`, { from, to });
      for (const id of [from, to]) degree.set(id, (degree.get(id) ?? 0) + 1);
    }
    const drawn = new Set<string>();
    // Documents are few beside code, and the reason to look: they go first.
    for (const [id] of [...degree].sort(
      ([left, one], [right, other]) =>
        Number(byId.get(right)!.nodeSource === "KNOWLEDGE") -
          Number(byId.get(left)!.nodeSource === "KNOWLEDGE") || other - one,
    )) {
      if (drawn.size >= DRAWN) break;
      drawn.add(id);
    }
    const links = [...pairs.values()].filter(
      ({ from, to }) => drawn.has(from) && drawn.has(to),
    );
    // Nothing on its own: that is what the list is for.
    const joined = new Set(links.flatMap(({ from, to }) => [from, to]));
    const most = [...joined].sort(
      (left, right) => degree.get(right)! - degree.get(left)!,
    );
    const biggest = Math.sqrt(degree.get(most[0]!) ?? 1);
    const stars = constellation(
      most.map((id) => ({
        id,
        radius: 6 + (Math.sqrt(degree.get(id)!) / biggest) * 16,
      })),
      links,
      { width: WIDTH, height: HEIGHT },
    );
    return {
      links,
      degree,
      named: new Set(most.slice(0, NAMED)),
      at: new Map(stars.map((star) => [star.id, star])),
      stars: stars.map((star) => {
        const node = byId.get(star.id)!;
        return { ...star, node, family: familyOf(node) };
      }),
    };
  }, [nodes, edges]);

  const lit =
    pointed ?? (selected && drawing.at.has(selected) ? selected : null);
  const touched = useMemo(() => {
    const ids = new Set<string>();
    if (lit)
      for (const { from, to } of drawing.links) {
        if (from === lit) ids.add(to);
        if (to === lit) ids.add(from);
      }
    return ids;
  }, [drawing, lit]);
  const said = lit ? drawing.stars.find(({ id }) => id === lit) : undefined;
  // What is lit, a colour or the biggest: as many names as there is room for.
  const wanted = drawing.stars.filter((star) =>
    lit
      ? star.id === lit || touched.has(star.id)
      : family
        ? star.family === family
        : drawing.named.has(star.id),
  );
  const written = namesThatFit(
    wanted
      .sort((one, other) => Number(other.id === lit) - Number(one.id === lit))
      .map(({ id, x, y, radius, node }) => ({
        id,
        x,
        y: y + radius,
        text: short(node.title, 24),
      })),
  );
  const kinds = new Map<string, number>();
  if (lit)
    for (const { from, to, type } of edges)
      if (from === lit || to === lit) {
        const key = `${relationLabel(type)}${from === lit ? " →" : " ←"}`;
        kinds.set(key, (kinds.get(key) ?? 0) + 1);
      }

  const zoom = (by: number, x = WIDTH / 2, y = HEIGHT / 2) =>
    setSeen((now) => {
      const scale = clamp(now.scale * by, 0.6, 4);
      const ratio = scale / now.scale;
      return { scale, x: x - (x - now.x) * ratio, y: y - (y - now.y) * ratio };
    });
  // With Ctrl, as in maps: the wheel alone keeps moving the page.
  useEffect(() => {
    const element = frame.current!;
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(
        element.getScreenCTM()!.inverse(),
      );
      zoom(Math.exp(-clamp(event.deltaY, -120, 120) * 0.003), point.x, point.y);
    };
    element.addEventListener("wheel", onWheel, { passive: false });
    return () => element.removeEventListener("wheel", onWheel);
  }, []);
  const onMove = (event: Pointer<SVGSVGElement>) => {
    const start = drag.current;
    if (!start) return;
    const [x, y] = [event.clientX - start.x, event.clientY - start.y];
    if (!start.far && Math.hypot(x, y) < 5) return;
    if (!start.far) event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { x: event.clientX, y: event.clientY, far: true };
    const unit = 1 / event.currentTarget.getScreenCTM()!.a;
    setSeen((now) => ({ ...now, x: now.x + x * unit, y: now.y + y * unit }));
  };

  return (
    <div className="stars">
      <svg
        ref={frame}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        role="group"
        aria-label={t("Dibujo de las relaciones")}
        className={lit || family ? "is-lit" : undefined}
        onPointerDown={(event) => {
          drag.current = { x: event.clientX, y: event.clientY, far: false };
        }}
        onPointerMove={onMove}
        onPointerUp={() => {
          // Kept until the click that follows, which must not choose.
          window.setTimeout(() => (drag.current = null));
        }}
        onPointerCancel={() => (drag.current = null)}
        onClick={(event) => {
          if (!drag.current?.far && event.target === event.currentTarget)
            onSelect(null);
        }}
      >
        <g transform={`translate(${seen.x} ${seen.y}) scale(${seen.scale})`}>
          {drawing.links.map(({ from, to }) => {
            const [one, other] = [drawing.at.get(from)!, drawing.at.get(to)!];
            const [x, y] = [other.x - one.x, other.y - one.y];
            return (
              <path
                key={`${from} ${to}`}
                className={
                  from === lit ? "is-out" : to === lit ? "is-in" : undefined
                }
                // Slightly bent, so that crossing lines can be followed.
                d={`M${one.x} ${one.y}Q${one.x + x / 2 - y * 0.12} ${one.y + y / 2 + x * 0.12} ${other.x} ${other.y}`}
              />
            );
          })}
          {drawing.stars.map((star) => {
            const near = star.id === lit || touched.has(star.id);
            const mine = !lit && family === star.family;
            return (
              <g
                key={star.id}
                role="button"
                tabIndex={0}
                aria-label={star.node.title}
                aria-pressed={star.id === selected}
                className={`is-${star.family}${near || mine ? " is-near" : ""}${star.id === lit ? " is-this" : ""}`}
                onPointerEnter={() => {
                  if (!drag.current) setPointed(star.id);
                }}
                onPointerLeave={() => setPointed(null)}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible"))
                    setPointed(star.id);
                }}
                onBlur={() => setPointed(null)}
                onClick={() => {
                  if (!drag.current?.far) onSelect(star.id);
                }}
                onDoubleClick={() => onEnter(star.id)}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  if (star.id === selected) onEnter(star.id);
                  else onSelect(star.id);
                }}
              >
                <circle
                  className="stars-reach"
                  cx={star.x}
                  cy={star.y}
                  r={Math.max(star.radius + 4, 13)}
                />
                <circle cx={star.x} cy={star.y} r={star.radius} />
              </g>
            );
          })}
          {/* Over every point, or the ones drawn later would cover them. */}
          {drawing.stars
            .filter(({ id }) => written.has(id))
            .map(({ id, x, y, radius, node }) => (
              <text key={id} x={x} y={y + radius + 14} aria-hidden="true">
                {short(node.title, 24)}
              </text>
            ))}
        </g>
      </svg>
      {said ? (
        <div className="stars-said" role="status">
          <strong>{said.node.title}</strong>
          <span>
            {said.node.path && said.node.path !== said.node.title
              ? short(said.node.path.split("/").slice(-3).join("/"), 44)
              : null}
          </span>
          <ul>
            {[...kinds]
              .sort((left, right) => right[1] - left[1])
              .slice(0, 4)
              .map(([kind, count]) => (
                <li key={kind}>
                  {kind} <b>{count}</b>
                </li>
              ))}
          </ul>
        </div>
      ) : null}
      <div className="stars-foot">
        <ul aria-label={t("Colores")}>
          {FAMILIES()
            .filter(([id]) => drawing.stars.some((star) => star.family === id))
            .map(([id, label]) => (
              <li key={id}>
                <button
                  type="button"
                  className={`is-${id}`}
                  aria-pressed={family === id}
                  onClick={() => setFamily(family === id ? null : id)}
                >
                  {label}
                </button>
              </li>
            ))}
        </ul>
        <div className="code-controls">
          <button
            type="button"
            aria-label={t("Acercar el dibujo")}
            onClick={() => zoom(1.3)}
          >
            <Icon name="add" />
          </button>
          <button
            type="button"
            aria-label={t("Alejar el dibujo")}
            onClick={() => zoom(1 / 1.3)}
          >
            <Icon name="less" />
          </button>
          <button
            type="button"
            aria-label={t("Ver el dibujo entero")}
            onClick={() => setSeen({ x: 0, y: 0, scale: 1 })}
          >
            <Icon name="fit" />
          </button>
          <Help about={t("cómo se lee el dibujo")}>
            {t(
              "Cada punto es un documento o una parte del código, más grande cuantas más relaciones tiene. Salen de los enlaces entre documentos, de lo que un modelo lee en ellos y del mapa de tu código. Pasa por encima para ver qué toca, pulsa para dejarlo fijo y dos veces para verlo de cerca. Con Ctrl y la rueda se acerca.",
            )}
          </Help>
        </div>
      </div>
    </div>
  );
}
