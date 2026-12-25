"use client";
import { t } from "../../lib/i18n";

import { useActionState } from "react";
import {
  projectTitle,
  type MappedProject,
  type TicketPlace,
} from "../../lib/code-map";
import { timeAgo } from "../../lib/labels";
import { ConfirmSubmit } from "../components/confirm-submit";
import { CopyValue } from "../components/copy-value";
import { Drawer } from "../components/drawer";
import { Field } from "../components/field";
import { Icon } from "../components/icons";
import { addRepository, chooseTickets, removeRepository } from "./actions";
import { toolOf } from "../../lib/tools";
import { RepositoryMark } from "./repository-mark";

export interface CodeBase {
  id: string;
  name: string;
}

const REASONS = (): Readonly<Record<string, string>> => ({
  PROJECT_EXISTS: t("Esa base ya tiene un repositorio con ese nombre."),
  REPOSITORY_ADDRESS_INVALID: t(
    "Escribe su dirección, como https://github.com/equipo/api, o equipo/api.",
  ),
  VAULT_NOT_FOUND: t("No puedes añadir repositorios a esa base."),
});

/** The repositories of the team: which there are, to add one or take it out. */
export function Repositories({
  projects,
  bases,
  places,
}: {
  places: readonly TicketPlace[];
  projects: readonly MappedProject[];
  bases: readonly CodeBase[];
}) {
  const [problem, add, adding] = useActionState(addRepository, null);
  const baseOf = ({ vaultId }: MappedProject) =>
    bases.find(({ id }) => id === vaultId)?.name;
  return (
    <Drawer
      label={t("Repositorios")}
      icon="folder"
      className="button repositories-open"
    >
      {projects.length ? (
        <ul className="repositories">
          {projects.map((project) => (
            <li key={project.id}>
              <div>
                {project.repositoryUrl ? (
                  <a
                    href={project.repositoryUrl}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <RepositoryMark address={project.repositoryUrl} />
                    <strong>{projectTitle(project)}</strong>
                  </a>
                ) : (
                  <span>
                    <Icon name="folder" />
                    <strong>{projectTitle(project)}</strong>
                  </span>
                )}
                <p className="muted">
                  {[
                    bases.length > 1 ? baseOf(project) : null,
                    project.map
                      ? t`mapa de ${timeAgo(project.map.madeAt)}`
                      : t("sin mapa todavía"),
                  ]
                    .filter(Boolean)
                    .join(", ")}
                </p>
              </div>
              {bases.some(({ id }) => id === project.vaultId) ? (
                <form action={removeRepository}>
                  <input type="hidden" name="project" value={project.id} />
                  <ConfirmSubmit
                    label={t("Quitar")}
                    question={t`¿Quitar ${projectTitle(project)}? Se borra su mapa de AKP; el repositorio no se toca.`}
                    confirmLabel={t("Sí, quitar")}
                  />
                </form>
              ) : null}
              {places.length ? (
                <form action={chooseTickets} className="repository-tickets">
                  <input type="hidden" name="project" value={project.id} />
                  <label>
                    {t("Sus tickets van a")}
                    <select
                      // A choice kept elsewhere shows here too.
                      key={`${project.tickets?.connectorId} ${project.tickets?.target} ${project.tickets?.chosen}`}
                      name="place"
                      defaultValue={
                        project.tickets?.chosen
                          ? `${project.tickets.connectorId} ${project.tickets.target}`
                          : ""
                      }
                      onChange={(event) => event.target.form?.requestSubmit()}
                    >
                      <option value="">
                        {project.tickets && !project.tickets.chosen
                          ? t`Sus issues de ${toolOf(project.tickets.provider)?.name ?? project.tickets.provider}`
                          : t("Sin decidir")}
                      </option>
                      {places.map((place) => (
                        <option
                          key={`${place.connectorId} ${place.target}`}
                          value={`${place.connectorId} ${place.target}`}
                        >
                          {`${toolOf(place.provider)?.name ?? place.provider}, ${place.name}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </form>
              ) : null}
              {project.map ? null : (
                <div className="repository-steps">
                  <p className="muted">
                    {t(
                      "En una terminal, dentro de la carpeta del repositorio:",
                    )}
                  </p>
                  <CopyValue
                    value={`akp project push --name ${project.slug} --base ${project.vaultId}`}
                    label={t("la orden")}
                  />
                  {project.repositoryUrl ? (
                    <>
                      <p className="muted">
                        {t("¿No lo tienes en este equipo? Descárgalo antes:")}
                      </p>
                      <CopyValue
                        value={`git clone ${project.repositoryUrl}`}
                        label={t("la orden")}
                      />
                    </>
                  ) : null}
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {bases.length ? (
        <form action={add} className="work-form">
          <h3>{t("Añadir un repositorio")}</h3>
          <Field
            label={t("Repositorio")}
            help={t(
              "AKP guarda dónde está, no lo lee. Su mapa llega cuando alguien ejecuta la orden dentro de su copia del repositorio.",
            )}
          >
            <input
              name="repository"
              required
              maxLength={500}
              autoComplete="off"
              placeholder="github.com/equipo/api"
            />
          </Field>
          {bases.length === 1 ? (
            <input type="hidden" name="vaultId" value={bases[0]!.id} />
          ) : (
            <Field label={t("Base")}>
              <select name="vaultId" defaultValue={bases[0]!.id}>
                {bases.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </Field>
          )}
          {problem ? (
            <p role="alert" className="field-problem">
              {REASONS()[problem] ?? t`No se pudo completar (${problem}).`}
            </p>
          ) : null}
          <button type="submit" className="button-primary" disabled={adding}>
            {t("Añadir")}
          </button>
        </form>
      ) : null}
    </Drawer>
  );
}
