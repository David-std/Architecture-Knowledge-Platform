import Link from "next/link";
import type { ReactNode } from "react";
import { can } from "../../lib/can";
import { t } from "../../lib/i18n";
import type { SceneName } from "../../lib/scenes";
import { Empty } from "./ui";

/** An action, only for whoever may carry it out. */
export async function IfMay({
  permission,
  spaceId,
  children,
}: {
  permission: string;
  spaceId?: string | null;
  children: ReactNode;
}) {
  return (await can(permission, spaceId)) ? children : null;
}

/** A whole page that is for someone with another role. */
export function NoAccess({
  scene,
  children,
}: {
  scene: SceneName;
  children: ReactNode;
}) {
  return (
    <Empty
      scene={scene}
      action={
        <Link className="button" href="/">
          {t("Ir al inicio")}
        </Link>
      }
    >
      {children}
    </Empty>
  );
}
