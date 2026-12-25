"use client";
import { t } from "../../lib/i18n";
import { useRouter } from "next/navigation";

/**
 * The base of a page's form. Choosing one shows it at once, unless something
 * is being written: then it waits for the form to be sent.
 */
export function BaseSelect({
  id,
  vaults,
  chosen,
  page,
}: {
  id: string;
  vaults: ReadonlyArray<{ id: string; name: string }>;
  chosen: string;
  page: string;
}) {
  const router = useRouter();
  return (
    <select
      id={id}
      name="vaultId"
      defaultValue={chosen}
      required
      onChange={({ target }) => {
        const fields = target.form ? [...new FormData(target.form)] : [];
        if (fields.some(([name, value]) => name === "q" && value)) return;
        const query = new URLSearchParams(
          fields.flatMap(([name, value]) =>
            typeof value === "string" && value ? [[name, value]] : [],
          ),
        );
        router.push(`${page}?${query}`, { scroll: false });
      }}
    >
      {chosen ? null : <option value="">{t("Elige una base")}</option>}
      {vaults.map((vault) => (
        <option key={vault.id} value={vault.id}>
          {vault.name}
        </option>
      ))}
    </select>
  );
}
