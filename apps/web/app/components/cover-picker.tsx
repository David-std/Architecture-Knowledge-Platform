"use client";
import { t } from "../../lib/i18n";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { organizationRefusal } from "../../lib/organizations";
import { DESIGNS, type BaseCover } from "../../lib/reading-room";
import { changeCover } from "../admin/spaces/actions";
import { ArtworkCover } from "./artwork-cover";
import { Icon } from "./icons";

/** The console's drawings to choose from, or a picture of one's own. */
export function CoverPicker({
  base,
}: {
  base: { id: string; cover?: BaseCover | null };
}) {
  const router = useRouter();
  const [waiting, start] = useTransition();
  const [problem, setProblem] = useState("");
  const chosen = base.cover?.design ?? (base.cover?.image ? null : "");

  const choose = (design: string) =>
    start(async () => {
      setProblem("");
      const code = await changeCover(base.id, design || null);
      if (code) setProblem(organizationRefusal(code));
      else router.refresh();
    });
  const upload = (file: File | undefined) => {
    if (!file) return;
    start(async () => {
      setProblem("");
      const body = new FormData();
      body.set("image", file);
      const answer = await fetch(`/api/covers/${base.id}`, {
        method: "POST",
        body,
      }).catch(() => null);
      if (answer?.ok) router.refresh();
      else
        setProblem(
          organizationRefusal(
            ((await answer?.json().catch(() => null)) as { code?: string })
              ?.code ?? "UNAVAILABLE",
          ),
        );
    });
  };

  return (
    <fieldset className="covers" aria-busy={waiting}>
      <legend>{t("Imagen")}</legend>
      <div>
        {["", ...DESIGNS.map(({ id }) => id)].map((design) => (
          <button
            key={design}
            type="button"
            aria-pressed={chosen === design}
            aria-label={
              design
                ? t`Sala ${DESIGNS.findIndex(({ id }) => id === design) + 1}`
                : t("La que le tocó al crearla")
            }
            disabled={waiting}
            onClick={() => choose(design)}
          >
            <ArtworkCover
              base={base.id}
              cover={design ? { design } : null}
              className="cover-sample"
            />
          </button>
        ))}
        {base.cover?.image ? (
          <button type="button" aria-pressed="true" aria-label={t("La tuya")}>
            <ArtworkCover
              base={base.id}
              cover={base.cover}
              className="cover-sample"
            />
          </button>
        ) : null}
      </div>
      <label className="button">
        <Icon name="add" />
        {t("Subir una imagen")}
        <input
          type="file"
          className="visually-hidden"
          accept="image/png,image/jpeg,image/webp"
          disabled={waiting}
          onChange={(event) => {
            upload(event.target.files?.[0]);
            event.target.value = "";
          }}
        />
      </label>
      {problem ? (
        <p role="alert" className="field-problem">
          {problem}
        </p>
      ) : null}
    </fieldset>
  );
}
