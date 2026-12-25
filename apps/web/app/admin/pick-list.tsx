import Link from "next/link";
import type { ReactNode } from "react";

/**
 * An entry of a list with a reading pane. Wide screens keep the scroll and
 * change the pane; narrow ones go to the pane alone, so they start at its top.
 */
export function Pick({
  href,
  selected,
  title,
  about,
  children,
}: {
  href: string;
  selected: boolean;
  title: ReactNode;
  about?: ReactNode;
  children: ReactNode;
}) {
  const content = (
    <>
      <strong>{title}</strong>
      {about ? <span className="pick-about">{about}</span> : null}
      <span className="pick-meta">{children}</span>
    </>
  );
  return (
    <li>
      <Link
        className="pick pick-wide"
        href={href}
        aria-current={selected ? "true" : undefined}
        scroll={false}
      >
        {content}
      </Link>
      <Link className="pick pick-narrow" href={href}>
        {content}
      </Link>
    </li>
  );
}
