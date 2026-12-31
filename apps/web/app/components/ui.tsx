import type { SceneName } from "../../lib/scenes";
import { Scene } from "./artwork-cover";
import { localized, t } from "../../lib/i18n";
import type { ReactNode } from "react";
import { isReference } from "../../lib/facts";
import { CopyValue } from "./copy-value";
import { Drawer } from "./drawer";
import { Help } from "./help";
import { Icon, type IconName } from "./icons";

/** The top of every page: what this is, its state and what can be done. */
export function PageHeader({
  title,
  description,
  help,
  state,
  actions,
}: {
  title: ReactNode;
  /** What is going on here now; never how to use the page. */
  description?: ReactNode;
  /** What the page is for, behind the question mark. */
  help?: ReactNode;
  state?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="page-head">
      <div className="page-head-text">
        <div className="with-help">
          <h1>{title}</h1>
          {help ? <Help about={t("qué es esta página")}>{help}</Help> : null}
        </div>
        {description ? <p>{description}</p> : null}
        {state ? <div className="page-head-state">{state}</div> : null}
      </div>
      {actions ? <div className="actions">{actions}</div> : null}
    </header>
  );
}

export function Section({
  id,
  title,
  description,
  help,
  action,
  children,
}: {
  id: string;
  title: ReactNode;
  description?: ReactNode;
  help?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="section" aria-labelledby={id}>
      <div className="section-head">
        <div className="with-help">
          <h2 id={id}>{title}</h2>
          {help ? <Help about={t("esta parte")}>{help}</Help> : null}
        </div>
        {action}
        {description ? <p>{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

export function Rows({ children }: { children: ReactNode }) {
  return <ul className="rows">{children}</ul>;
}

/** One thing in a list: title and state, what it is about, then its facts. */
export function Row({
  title,
  status,
  summary,
  meta,
  detail,
  action,
}: {
  title: ReactNode;
  status?: ReactNode;
  summary?: ReactNode;
  meta?: ReactNode[];
  /** Block content under the facts, such as technical detail. */
  detail?: ReactNode;
  action?: ReactNode;
}) {
  const facts = meta?.filter(Boolean) ?? [];
  return (
    <li className="row">
      <div className="row-main">
        <p className="row-title">{title}</p>
        {summary ? <p className="row-summary">{summary}</p> : null}
        {facts.length ? (
          <p className="row-meta">
            {facts.map((fact, index) => (
              <span key={index}>{fact}</span>
            ))}
          </p>
        ) : null}
      </div>
      <div className="row-status">{status}</div>
      <div className="row-action">{action}</div>
      {detail ? <div className="row-detail">{detail}</div> : null}
    </li>
  );
}

export type Tone = "ok" | "attention" | "critical" | "quiet";

const TONE_ICON: Record<Tone, IconName> = {
  ok: "approved",
  attention: "waiting",
  critical: "alert",
  quiet: "dot",
};

/** A state in words. The icon differs per tone, so colour is never alone. */
export function Status({
  tone,
  icon = TONE_ICON[tone],
  children,
}: {
  tone: Tone;
  /** Another mark than the one of its tone, always with its words. */
  icon?: IconName;
  children: ReactNode;
}) {
  return (
    <span className={`status is-${tone}`}>
      <Icon name={icon} size={14} />
      {children}
    </span>
  );
}

const AUTHORITY = localized(
  () =>
    ({
      source: t("Fuente"),
      draft: t("Borrador"),
      approved: t("Aprobado"),
    }) as const,
);

/** What a text is: captured material, a proposal or approved knowledge. */
export function Authority({
  kind,
  label,
}: {
  kind: keyof typeof AUTHORITY;
  /** A more exact word for the same authority, such as "Sin revisar". */
  label?: string | undefined;
}) {
  return (
    <span className={`authority is-${kind}`}>
      <Icon name={kind} size={12} />
      {label ?? AUTHORITY[kind]}
    </span>
  );
}

export function Notice({
  tone,
  title,
  children,
  role = "note",
}: {
  tone?: Exclude<Tone, "quiet">;
  title?: ReactNode;
  children?: ReactNode;
  role?: "note" | "status" | "alert";
}) {
  return (
    <div className={`notice ${tone ? `is-${tone}` : ""}`} role={role}>
      <span className="notice-icon">
        <Icon name={NOTICE_ICONS[tone ?? "plain"]} size={18} />
      </span>
      <div className="notice-text">
        {title ? <strong>{title}</strong> : null}
        {children}
      </div>
    </div>
  );
}

const NOTICE_ICONS = {
  ok: "approved",
  attention: "waiting",
  critical: "alert",
  plain: "help",
} as const satisfies Record<string, IconName>;

/** Nothing to show: say why and offer the next useful step. */
export function Empty({
  children,
  action,
  scene,
}: {
  children: ReactNode;
  action?: ReactNode;
  /** For a whole page without anything yet: an illustration, and centred. */
  scene?: SceneName;
}) {
  return (
    <div className={scene ? "empty is-page" : "empty"} role="status">
      {scene ? <Scene name={scene} /> : null}
      <p>{children}</p>
      {/* An action may bring a whole form, which cannot be in a paragraph. */}
      {action ? <div>{action}</div> : null}
    </div>
  );
}

/** Label and value in two aligned columns; only references can be copied. */
export function Facts({
  items,
}: {
  items: ReadonlyArray<
    readonly [label: string, value: string | null | undefined]
  >;
}) {
  const present = items.filter((item): item is [string, string] =>
    Boolean(item[1]),
  );
  return (
    <dl className="facts">
      {present.map(([label, value], index) => (
        <div key={`${label}-${index}`}>
          <dt>{label}</dt>
          <dd>
            {isReference(value) ? (
              <CopyValue value={value} label={label} />
            ) : (
              value
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

/**
 * Identifiers, hashes, paths and codes, complete, in a sheet at the side.
 * Entries without a value are left out.
 */
export function TechDetails({
  summary = t("Detalles técnicos"),
  items,
  children,
}: {
  summary?: string;
  items?: Array<[label: string, value: string | null | undefined]>;
  children?: ReactNode;
}) {
  const present = (items ?? []).filter((item): item is [string, string] =>
    Boolean(item[1]),
  );
  if (!present.length && !children) return null;
  return (
    <Drawer label={summary}>
      {present.length ? <Facts items={present} /> : null}
      {children}
    </Drawer>
  );
}
