"use client";
import { t } from "../../lib/i18n";

import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  countOf,
  crumbsOf,
  isDatabaseId,
  isSymbolId,
  languageShares,
  lastPart,
  moduleTitle,
  projectTitle,
  readWhere,
  shorten,
  technologiesOf,
  whereHref,
  withDatabases,
  type ClassesAnswer,
  type MapLink,
  type MapNode,
  type MappedProject,
  type TicketPlace,
  type PlaceAnswer,
  type Where,
} from "../../lib/code-map";
import { timeAgo } from "../../lib/labels";
import { Drawer } from "../components/drawer";
import { Help } from "../components/help";
import { Icon } from "../components/icons";
import { Empty } from "../components/ui";
import { Canvas, type CanvasLink } from "./canvas";
import { classCards, mapCards, Mark, wordsOf } from "./cards";
import { CodeSearch } from "./code-search";
import { Details, homeOf, type Around } from "./details";
import { Repositories, type CodeBase } from "./repositories";
import { RepositoryMark } from "./repository-mark";
import { askForMap } from "./actions";
import { ImpactView } from "./impact-view";
import { useAnswer } from "./use-answer";

const PHONE = "(max-width: 760px)";
const onPhone = (changed: () => void) => {
  const query = window.matchMedia(PHONE);
  query.addEventListener("change", changed);
  return () => query.removeEventListener("change", changed);
};

const NO_NODES: MapNode[] = [];
const NO_LINKS: MapLink[] = [];

export function CodeScreen({
  projects: all,
  managed,
  places,
  bases,
}: {
  /** Those of the base in use. */
  projects: readonly MappedProject[];
  /** Those of every base, to add, open and take out. */
  managed: readonly MappedProject[];
  places: readonly TicketPlace[];
  bases: readonly CodeBase[];
}) {
  const projects = useMemo(() => all.filter(({ map }) => map), [all]);
  const params = useSearchParams();
  // Two bases may have a project of the same name.
  const nameOf = ({ id, slug }: MappedProject) =>
    projects.filter((one) => one.slug === slug).length > 1 ? id : slug;
  const where = readWhere(params, nameOf(projects[0]!));
  const { project, at, view, seen, changing } = where;
  const phone = useSyncExternalStore(
    onPhone,
    () => window.matchMedia(PHONE).matches,
    () => false,
  );
  const [listed, setListed] = useState(false);

  /** A new place can be gone back from; opening details of a part cannot. */
  const go = (change: Partial<Where>) => {
    const next = { ...where, ...change };
    const moved =
      next.project !== project ||
      next.at !== at ||
      next.view !== view ||
      next.changing.join() !== changing.join();
    window.history[moved ? "pushState" : "replaceState"](
      null,
      "",
      whereHref(next),
    );
  };
  const link = (change: Partial<Where>) => ({
    href: whereHref({ ...where, ...change }),
    onClick: (event: React.MouseEvent) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
      event.preventDefault();
      go(change);
    },
  });

  const root = useAnswer<PlaceAnswer>(project, "map", { at: "" });
  const level = useAnswer<PlaceAnswer>(project, "map", { at });
  const classes = useAnswer<ClassesAnswer>(
    project,
    "classes",
    view === "clases" ? { at: at || "." } : null,
  );
  const whole = root.data;
  const place = level.data;
  const technologies = useMemo(() => whole?.here.technologies ?? [], [whole]);
  const modules = useMemo(
    () => (whole?.nodes ?? []).map(({ id }) => id),
    [whole],
  );
  const { nodes, links } = useMemo(
    () =>
      !place || !modules.length
        ? { nodes: NO_NODES, links: NO_LINKS }
        : place.at
          ? place
          : withDatabases(place),
    [place, modules],
  );
  const cards = useMemo(
    () => mapCards(nodes, modules, technologies),
    [nodes, modules, technologies],
  );

  const enter = (id: string) => {
    if (id === "." || isDatabaseId(id)) return;
    if (isSymbolId(id)) reveal(id);
    else go({ at: id, seen: null, view: "mapa" });
  };
  const reveal = (id: string) => {
    if (view === "mapa" && nodes.some((one) => one.id === id)) go({ seen: id });
    else go({ at: homeOf(id, modules), seen: id, view: "mapa" });
  };
  const impact = (id: string) =>
    go({ view: "impacto", changing: [id], seen: null });

  const mapped = projects.find((one) => nameOf(one) === project);
  const name = mapped
    ? projectTitle(mapped)
    : (whole?.here.repository ?? project);
  const around: Around = {
    name,
    project,
    modules,
    root: whole,
    level: place,
    reveal,
    enter,
    impact,
  };

  const panel = useRef<HTMLElement>(null);
  // On a phone the details are below the list: go to them when one is opened.
  useEffect(() => {
    if (phone && seen) panel.current?.scrollIntoView({ block: "start" });
  }, [phone, seen]);

  const crumbs = crumbsOf(at, modules);
  const startOfImpact =
    seen && !isDatabaseId(seen) && !modules.includes(seen)
      ? [seen]
      : place?.here.file
        ? [at]
        : [];
  const select = useCallback(
    (id: string | null) => {
      const now = readWhere(
        new URLSearchParams(window.location.search),
        project,
      );
      window.history.replaceState(null, "", whereHref({ ...now, seen: id }));
    },
    [project],
  );

  let body: ReactNode;
  if (root.problem || level.problem)
    body = (
      <Empty
        action={
          at ? (
            <a className="button" {...link({ at: "", seen: null })}>
              {t("Ver todo el repositorio")}
            </a>
          ) : null
        }
      >
        {level.problem === "PLACE_NOT_FOUND"
          ? t("Ese lugar ya no está en el mapa.")
          : t("No se pudo leer. Prueba otra vez.")}
      </Empty>
    );
  else if (view === "impacto")
    body = (
      <ImpactView
        project={project}
        modules={modules}
        common={whole?.here.main ?? []}
        changing={changing}
        seen={seen}
        onChange={(next) => go({ changing: next, seen: null })}
        onSelect={select}
      />
    );
  else if (view === "clases")
    body = (
      <Classes
        modules={modules}
        answer={classes.data}
        problem={classes.problem}
        selected={seen}
        listed={phone || listed}
        onSelect={select}
      />
    );
  else if (!place || !whole)
    body = (
      <p className="muted code-wait" role="status">
        {t("Cargando…")}
      </p>
    );
  else if (phone || listed)
    body = (
      <PartList
        nodes={nodes}
        links={links}
        around={around}
        selected={seen}
        onSelect={select}
      />
    );
  else
    body = (
      <Canvas
        name={t`Dibujo de ${at || name}`}
        items={cards}
        links={links as readonly CanvasLink[]}
        selected={seen}
        onSelect={select}
        onEnter={enter}
        help={t(
          "Arriba está quien usa y abajo lo que se usa. Una línea más gruesa son más usos. La barra de cada caja es su tamaño en líneas de código, y las cajas con borde oscuro son las más usadas. Con borde discontinuo, lo que queda fuera de este lugar. Pulsa para ver solo sus relaciones y dos veces para entrar. Arrastra una caja, o el fondo, para moverlos.",
        )}
      />
    );

  const open = view !== "impacto" || Boolean(seen);
  return (
    <main className="code">
      <header className="code-head">
        <div className="with-help">
          <h1>{t("Código")}</h1>
          <Help about={t("qué es esta página")}>
            {t(
              "El mapa de los repositorios del equipo: qué hace cada parte, con qué se conecta y a qué afecta cambiarla. Se guarda el mapa, nunca el código.",
            )}
          </Help>
        </div>
        {projects.length > 1 ? (
          <label>
            <span className="field-name">{t("Repositorio")}</span>
            <select
              value={project}
              onChange={(event) =>
                go({
                  project: event.target.value,
                  at: "",
                  seen: null,
                  changing: [],
                  view: "mapa",
                })
              }
            >
              {projects.map((one) => (
                <option key={one.id} value={nameOf(one)}>
                  {projectTitle(one)}
                </option>
              ))}
            </select>
          </label>
        ) : null}
        <Repositories places={places} projects={managed} bases={bases} />
        <CodeSearch
          project={project}
          label={t("Buscar un archivo o una función")}
          onPick={reveal}
        />
      </header>
      {whole ? <Strip answer={whole} project={mapped} /> : null}
      <div className="code-bar">
        {mapped?.repositoryUrl ? (
          <a
            className="code-home"
            href={mapped.repositoryUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={t`Abrir ${name} en ${new URL(mapped.repositoryUrl).hostname}`}
            data-tip={new URL(mapped.repositoryUrl).hostname}
          >
            <RepositoryMark address={mapped.repositoryUrl} />
          </a>
        ) : null}
        <nav aria-label={t("Dónde estás")} className="code-crumbs">
          <ol>
            <li>
              <a
                {...link({ at: "", seen: null })}
                aria-current={at ? undefined : "page"}
              >
                {name}
              </a>
            </li>
            {crumbs.map((crumb) => (
              <li key={crumb.at}>
                <a
                  {...link({ at: crumb.at, seen: null })}
                  title={crumb.at}
                  aria-current={crumb.at === at ? "page" : undefined}
                >
                  {shorten(crumb.label, 34)}
                </a>
              </li>
            ))}
          </ol>
        </nav>
        {view === "impacto" || phone ? null : (
          <div
            className="view-switch is-small"
            role="group"
            aria-label={t("Cómo verlo")}
          >
            <button
              type="button"
              aria-label={t("Dibujo")}
              data-tip={t("Dibujo")}
              aria-pressed={!listed}
              onClick={() => setListed(false)}
            >
              <Icon name="relations" />
            </button>
            <button
              type="button"
              aria-label={t("Lista")}
              data-tip={t("Lista")}
              aria-pressed={listed}
              onClick={() => setListed(true)}
            >
              <Icon name="list" />
            </button>
          </div>
        )}
        <nav aria-label={t("Vistas")} className="views">
          {(
            [
              ["mapa", t("Mapa")],
              ["clases", t("Clases")],
              ["impacto", t("Impacto")],
            ] as const
          ).map(([id, label]) => (
            <a
              key={id}
              {...link({
                view: id,
                seen: null,
                changing:
                  id === "impacto" && !changing.length
                    ? startOfImpact
                    : changing,
              })}
              aria-current={view === id ? "page" : undefined}
            >
              {label}
            </a>
          ))}
        </nav>
      </div>
      <div className={open ? "code-work" : "code-work is-wide"}>
        <div className="code-view" aria-busy={level.waiting}>
          {body}
        </div>
        {open && whole ? (
          <aside ref={panel} className="code-panel" aria-label={t("Detalles")}>
            {seen ? (
              <button
                type="button"
                className="code-close"
                aria-label={t("Cerrar los detalles")}
                onClick={() => select(null)}
              >
                <Icon name="close" />
              </button>
            ) : null}
            <Details id={seen ?? at} around={around} />
          </aside>
        ) : null}
      </div>
    </main>
  );
}

const SHADES = 4;

/** What the repository is made of, and which commit this map is of. */
function Strip({
  answer,
  project,
}: {
  answer: PlaceAnswer;
  project: MappedProject | undefined;
}) {
  const { here, commit, madeAt } = answer;
  const shares = languageShares(here.languages ?? []);
  const technologies = here.technologies ?? [];
  const groups = [
    [t("Marcos"), technologiesOf(technologies, "framework")],
    [t("Bases de datos"), technologiesOf(technologies, "database")],
    [t("Herramientas"), technologiesOf(technologies, "tool")],
    [t("Librerías"), technologiesOf(technologies, "library")],
  ] as const;
  return (
    <div className="code-strip">
      <div className="code-languages">
        <div aria-hidden="true">
          {shares.map(({ name, share }, index) => (
            <span
              key={name}
              data-shade={Math.min(index, SHADES - 1)}
              style={{ flexGrow: share }}
            />
          ))}
        </div>
        <ul aria-label={t("Lenguajes")}>
          {shares.slice(0, SHADES).map(({ name, share }, index) => (
            <li key={name} data-shade={index}>
              {name} <small>{share < 1 ? "<1" : Math.round(share)} %</small>
            </li>
          ))}
        </ul>
      </div>
      <dl>
        {groups.slice(0, 3).map(([label, held]) =>
          held.length ? (
            <div key={label}>
              <dt>{label}</dt>
              <dd>
                {held
                  .slice(0, 3)
                  .map(({ name }) => name)
                  .join(", ")}
              </dd>
            </div>
          ) : null,
        )}
      </dl>
      {technologies.length ? (
        <Drawer label={t("Todas las tecnologías")} icon="space">
          <section className="drawer-group">
            <h3>{t("Lenguajes")}</h3>
            <dl className="facts">
              {(here.languages ?? []).map(({ name, files, lines, reading }) => (
                <div key={name}>
                  <dt>{name}</dt>
                  <dd>
                    {[
                      countOf(files, t("archivo"), t("archivos")),
                      countOf(lines, t("línea"), t("líneas")),
                      ...(reading === "names" ? [t("usos por nombre")] : []),
                    ].join(", ")}
                  </dd>
                </div>
              ))}
            </dl>
          </section>
          {groups.map(([label, held]) =>
            held.length ? (
              <section key={label} className="drawer-group">
                <h3>{label}</h3>
                <dl className="facts">
                  {held.map(({ name, version, modules }) => (
                    <div key={name}>
                      <dt>
                        {name} {version}
                      </dt>
                      <dd>
                        {modules
                          .map((id) => moduleTitle(id, modules))
                          .join(", ")}
                      </dd>
                    </div>
                  ))}
                </dl>
              </section>
            ) : null,
          )}
          {here.gaps?.length ? (
            <section className="drawer-group">
              <h3>{t("Fuera del mapa")}</h3>
              <ul>
                {here.gaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            </section>
          ) : null}
        </Drawer>
      ) : null}
      <p className="code-commit">
        <span title={commit}>
          <code>{commit.slice(0, 7)}</code>, {timeAgo(madeAt)}
        </span>
        {here.dirty ? (
          <span className="status is-attention">
            <Icon name="waiting" size={14} />
            {t("Con cambios sin confirmar")}
          </span>
        ) : null}
        {project?.behind ? (
          <span className="status is-attention">
            <Icon name="waiting" size={14} />
            {t("Hay cambios sin traer")}
          </span>
        ) : null}
        {project?.askedAt ? (
          <span className="status">
            <Icon name="waiting" size={14} />
            {t("Actualización pedida")}
          </span>
        ) : project ? (
          <span className="map-update">
            <button
              type="button"
              className="button-quiet"
              onClick={() => {
                const form = new FormData();
                form.set("project", project.id);
                void askForMap(form);
              }}
            >
              <Icon name="processing" size={14} />
              {t("Actualizar")}
            </button>
            <Help about={t("cómo se actualiza el mapa")}>
              {t(
                "El código no sale de la computadora donde está. Lo trae tu próximo agente que consulte el mapa, o tú con «akp project push». Con «akp project auto» se actualiza solo en cada commit.",
              )}
            </Help>
          </span>
        ) : null}
      </p>
    </div>
  );
}

function Classes({
  modules,
  answer,
  problem,
  selected,
  listed,
  onSelect,
}: {
  modules: readonly string[];
  answer: ClassesAnswer | null;
  problem: string | null;
  selected: string | null;
  listed: boolean;
  onSelect: (id: string | null) => void;
}) {
  const [every, setEvery] = useState(false);
  const [zone, setZone] = useState<string | null>(null);
  const { cards, lines, alone } = useMemo(() => {
    const { boxes, lines } = answer?.diagram ?? { boxes: [], lines: [] };
    const related = new Set(lines.flatMap(({ from, to }) => [from, to]));
    const joined = boxes.filter(({ id }) => related.has(id));
    // With no relations at all, what there is to see is the classes.
    const shown =
      every || !joined.length
        ? [
            ...joined,
            // Of similar height together, so that the rows are even.
            ...boxes
              .filter(({ id }) => !related.has(id))
              .sort((a, b) => b.members.length - a.members.length),
          ]
        : joined;
    return {
      cards: classCards(shown, modules).filter(
        ({ group }) => zone === null || group === zone,
      ),
      alone: joined.length ? boxes.length - joined.length : 0,
      lines: lines.map(({ from, to, kind }): CanvasLink => ({
        from,
        to,
        uses: 1,
        kind: kind === "extends" || kind === "implements" ? kind : "use",
      })),
    };
  }, [answer, every, modules, zone]);
  const nameOf = (module: string) =>
    module ? moduleTitle(module, modules) : t("Raíz");
  if (problem) return <Empty>{t("No se pudo leer. Prueba otra vez.")}</Empty>;
  if (!answer)
    return (
      <p className="muted code-wait" role="status">
        {t("Cargando…")}
      </p>
    );
  if (!cards.length)
    return <Empty>{t("Aquí no hay clases ni interfaces.")}</Empty>;
  return (
    <>
      {zone !== null && !listed ? (
        <p className="code-zone">
          <button type="button" onClick={() => setZone(null)}>
            <Icon name="previous" />
            {t("Todos los módulos")}
          </button>
          <strong>{nameOf(zone)}</strong>
          <span className="muted">
            {countOf(cards.length, t("clase"), t("clases"))}
          </span>
        </p>
      ) : null}
      {listed ? (
        <ul className="code-list">
          {answer.diagram.boxes.map((box) => (
            <li key={box.id}>
              <button
                type="button"
                aria-pressed={box.id === selected}
                onClick={() => onSelect(box.id)}
              >
                <Mark
                  node={{
                    id: box.id,
                    name: box.name,
                    kind: "symbol",
                    symbolKind: box.kind,
                    size: 0,
                    rank: 0,
                  }}
                />
                <span>
                  <strong>{box.name}</strong>
                  <small>
                    {box.members.length
                      ? countOf(box.members.length, t("miembro"), t("miembros"))
                      : lastPart(box.file)}
                  </small>
                  {box.doc ? <em>{box.doc}</em> : null}
                </span>
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <Canvas
          key={zone ?? "all"}
          nameOf={nameOf}
          onFrame={setZone}
          name={t("Diagrama de clases")}
          items={cards}
          links={lines}
          selected={selected}
          onSelect={onSelect}
          help={t(
            "Flecha con triángulo: hereda de la clase de arriba. Triángulo y línea discontinua: cumple ese contrato. Flecha fina: la usa. Se ven como máximo las 40 más usadas de este lugar.",
          )}
        />
      )}
      {alone && !listed ? (
        <button
          type="button"
          className="code-more"
          aria-pressed={every}
          onClick={() => setEvery((shown) => !shown)}
        >
          {every
            ? t("Ver solo las relacionadas")
            : t`Ver también ${alone} sin relaciones`}
        </button>
      ) : null}
    </>
  );
}

/** The same level without the drawing: for phones, and for whoever prefers it. */
function PartList({
  nodes,
  links,
  around,
  selected,
  onSelect,
}: {
  nodes: readonly MapNode[];
  links: readonly MapLink[];
  around: Around;
  selected: string | null;
  onSelect: (id: string) => void;
}) {
  const technologies = around.root?.here.technologies ?? [];
  const used = (id: string) =>
    links.reduce((sum, { to, uses }) => sum + (to === id ? uses : 0), 0);
  const part = (outside: boolean) =>
    nodes
      .filter((node) => Boolean(node.outside) === outside)
      .sort((left, right) => right.rank - left.rank)
      .map((node) => {
        const { title, about } = wordsOf(node, around.modules, technologies);
        const uses = used(node.id);
        const why = node.purpose ?? node.detail;
        return (
          <li key={node.id}>
            <button
              type="button"
              title={node.id}
              aria-pressed={node.id === selected}
              onClick={() => onSelect(node.id)}
            >
              <Mark node={node} />
              <span>
                <strong>{title}</strong>
                <small>
                  {about}
                  {uses && !isDatabaseId(node.id)
                    ? `, ${countOf(uses, t("uso"), t("usos"))}`
                    : ""}
                </small>
                {why ? <em>{why}</em> : null}
              </span>
            </button>
            {node.kind === "symbol" ||
            node.id === "." ||
            isDatabaseId(node.id) ? null : (
              <button
                type="button"
                className="code-enter"
                aria-label={t`Entrar en ${node.id}`}
                onClick={() => around.enter(node.id)}
              >
                <Icon name="next" />
              </button>
            )}
          </li>
        );
      });
  const outside = part(true);
  return (
    <div className="code-lists">
      <ul className="code-list">{part(false)}</ul>
      {outside.length ? (
        <>
          <h2>{t("Fuera de aquí")}</h2>
          <ul className="code-list">{outside}</ul>
        </>
      ) : null}
    </div>
  );
}
