"use client";

import { useRouter } from "next/navigation";
import { useTransition } from "react";
import { t } from "../../lib/i18n";

export interface Base {
  id: string;
  name: string;
}

/** Which base the page is about; with one there is nothing to choose. */
export function BaseSwitcher({
  bases,
  selected,
  path,
  name = "vaultId",
  label = t("Base"),
}: {
  bases: readonly Base[];
  selected: Base;
  path: string;
  /** What the address calls it. */
  name?: string;
  label?: string;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  if (bases.length < 2) return null;
  return (
    <label className="base-switcher" aria-busy={pending}>
      <span className="field-name">{label}</span>
      <select
        // A page shown again for another base starts from that base.
        key={selected.id}
        defaultValue={selected.id}
        onChange={(event) => {
          const id = event.currentTarget.value;
          start(() => router.push(`${path}?${name}=${encodeURIComponent(id)}`));
        }}
      >
        {bases.map((base) => (
          <option key={base.id} value={base.id}>
            {base.name}
          </option>
        ))}
      </select>
    </label>
  );
}
