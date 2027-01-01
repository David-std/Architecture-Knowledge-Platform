import { createHash } from "node:crypto";
import {
  CodeMapIndex,
  choicesText,
  classMermaid,
  fileText,
  impactText,
  moduleMermaid,
  overviewText,
  pathText,
  purposesPath,
  purposesRequest,
  readPurposes,
  searchText,
  symbolText,
  unpackCodeMap,
  type Purpose,
  type SymbolBrief,
} from "@akp/code-map/server";
import { projectCodeGraphIdentity } from "@akp/contracts";
import {
  addProject,
  documentsNaming,
  listCodeMaps,
  listMappedProjects,
  noteProjectState,
  pathMatchesVaultPrefix,
  readActiveDocument,
  readBaseSpace,
  removeProject,
  resolveAuthorizedVaultScope,
  saveCodeMap,
  setProjectAddress,
  setProjectTickets,
  listToolConnections,
  type MappedProject,
  type NamingDocument,
  type Postgres,
} from "@akp/postgres";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { withinAgentFloor } from "../agent-content-policy.js";
import {
  actorOf,
  audit,
  hasPathAccess,
  hasUnrestrictedPathAccess,
  requirePermission,
  requirePrincipalAction,
  type Actor,
} from "../auth.js";
import { codeMapIndex } from "../code-map-indexes.js";
import { authorizedVaultIds } from "./knowledge.js";

const LARGEST_UPLOAD = 40 * 1024 * 1024;

/** Where people open a repository; shown as a link, never fetched. */
const RepositoryUrl = z
  .string()
  .max(500)
  .regex(/^https:\/\/[a-z0-9.-]+\/[\w.~/-]+$/u);

const NewProject = z
  .object({ vaultId: z.string().guid(), repositoryUrl: RepositoryUrl })
  .strict();

/** The name a repository gets here from its address, as when it is pushed. */
const slugOf = (repositoryUrl: string) =>
  repositoryUrl
    .replace(/\/+$/u, "")
    .split("/")
    .at(-1)!
    .toLowerCase()
    .replace(/\.git$/u, "")
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 80);

const Upload = z
  .object({
    spaceId: z.string().guid(),
    vaultId: z.string().guid(),
    slug: z.string().regex(/^[a-z0-9][a-z0-9-]{0,79}$/u),
    map: z.string().min(1),
    repositoryUrl: RepositoryUrl.optional(),
  })
  .strict();

const words = z.string().trim().min(1).max(1_500);
const many = z
  .union([words, z.array(words).min(1).max(100)])
  .transform((value) => (Array.isArray(value) ? value : [value]));
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const Questions = {
  view: z.object({
    at: z.string().max(1_500).default(""),
    tests: flag.optional(),
  }),
  overview: z.object({
    tokens: z.coerce.number().int().min(300).max(20_000).default(2_000),
  }),
  search: z.object({
    q: words,
    limit: z.coerce.number().int().min(1).max(50).default(12),
  }),
  symbol: z.object({ ref: words, all: flag.optional() }),
  file: z.object({ path: words, all: flag.optional() }),
  impact: z.object({
    all: flag.optional(),
    ref: many,
    depth: z.coerce.number().int().min(1).max(8).default(3),
  }),
  path: z.object({ from: words, to: words }),
  classes: z.object({ at: words, all: flag.optional() }),
  changes: z.object({
    all: flag.optional(),
    since: z
      .string()
      .regex(/^[a-f0-9]{7,40}$/u)
      .optional(),
  }),
  purposes: z.object({}),
} as const;

interface Asked {
  actor: Actor;
  project: MappedProject;
  index: CodeMapIndex;
}

/**
 * The map of a team's repositories: made by `akp project push` where the code
 * is, kept without its source, and asked in questions with short answers.
 * Every answer has `text` for an assistant and the same as data for a screen.
 */
export function registerCodeMapRoutes(
  app: FastifyInstance,
  db: Postgres,
): void {
  const indexOf = (mapId: string) => codeMapIndex(db, mapId);

  async function reachable(actor: Actor): Promise<MappedProject[]> {
    const scope = await authorizedVaultIds(db, actor, "knowledge:read", false);
    return (await listMappedProjects(db, scope.vaultIds)).filter(
      ({ slug, spaceId, vaultId }) =>
        hasPathAccess(actor, spaceId, "knowledge:read", `projects/${slug}`) &&
        pathMatchesVaultPrefix(
          `projects/${slug}`,
          scope.accessByVault[vaultId]?.pathPrefix,
        ),
    );
  }

  /** "-" is the only project there is, so nobody has to look its name up. */
  async function ask<Question extends z.ZodType>(
    request: FastifyRequest<{ Params: { project: string } }>,
    reply: FastifyReply,
    question: Question,
  ): Promise<(Asked & { input: z.infer<Question> }) | null> {
    const input = question.safeParse(request.query);
    if (!input.success) {
      await reply
        .code(400)
        .send({ code: "INVALID_REQUEST", issues: input.error.issues });
      return null;
    }
    const actor = actorOf(request)!;
    const wanted = request.params.project;
    const projects = await reachable(actor);
    const mapped = projects.filter(({ map }) => map);
    const found =
      wanted === "-"
        ? mapped
        : projects.filter(({ id, slug }) => id === wanted || slug === wanted);
    if (found.length > 1) {
      await reply.code(409).send({
        code: "PROJECT_AMBIGUOUS",
        projects: found.map(({ id, slug }) => ({ id, slug })),
      });
      return null;
    }
    const [project] = found;
    if (!project?.map) {
      await reply
        .code(404)
        .send({ code: project ? "CODE_MAP_MISSING" : "PROJECT_NOT_FOUND" });
      return null;
    }
    return {
      actor,
      project,
      index: await indexOf(project.map.id),
      input: input.data,
    };
  }

  async function readable(
    { actor, project }: Asked,
    documents: readonly NamingDocument[],
  ): Promise<NamingDocument[]> {
    const open = documents.filter(({ path }) =>
      hasPathAccess(actor, project.spaceId, "knowledge:read", path),
    );
    const allowed = await withinAgentFloor(
      db,
      actor,
      open.map(({ id }) => id),
    );
    return open.filter(({ id }) => allowed.has(id));
  }

  async function purposesOf(asked: Asked): Promise<Map<string, Purpose>> {
    const document = await readActiveDocument(db, {
      vaultId: asked.project.vaultId,
      path: purposesPath(asked.project.slug),
    });
    const [allowed] = await readable(asked, document ? [document] : []);
    return allowed ? readPurposes(allowed.body, true) : new Map();
  }

  /** Decisions and rules that name this place, for whoever changes it. */
  async function knowledgeOn(asked: Asked, names: readonly string[]) {
    const own = purposesPath(asked.project.slug);
    const documents = await readable(
      asked,
      await documentsNaming(db, {
        vaultId: asked.project.vaultId,
        names,
        limit: 20,
      }),
    );
    return documents
      .filter(({ path }) => path !== own)
      .map(({ id, title, path, type }) => ({ id, title, path, type }));
  }

  const answer = (asked: Asked, text: string, data: object = {}) => ({
    project: asked.project.slug,
    commit: asked.index.map.commit,
    madeAt: asked.project.map!.madeAt,
    // Whoever has the code at hand brings the map up to date.
    text:
      asked.project.behind || asked.project.askedAt
        ? `The repository has changes that this map does not have. Run \`akp project push\` in its folder to bring them.\n${text}`
        : text,
    ...data,
  });
  const withKnowledge = (
    text: string,
    documents: ReadonlyArray<{ title: string; path: string; type: string }>,
  ) =>
    documents.length
      ? `${text}\nknowledge that names it:\n${documents
          .map(({ title, path, type }) => `  ${title} (${type}, ${path})`)
          .join("\n")}`
      : text;

  const read = {
    preHandler: [
      requirePermission("knowledge:read"),
      requirePrincipalAction("knowledge:read"),
    ],
  };
  type Route = { Params: { project: string } };

  app.post(
    "/v1/projects/maps",
    {
      preHandler: [
        requirePermission("source:write"),
        requirePrincipalAction("source:add"),
      ],
      bodyLimit: LARGEST_UPLOAD,
    },
    async (request, reply) => {
      const input = Upload.safeParse(request.body);
      if (!input.success)
        return reply
          .code(400)
          .send({ code: "INVALID_REQUEST", issues: input.error.issues });
      const { spaceId, vaultId, slug } = input.data;
      const actor = actorOf(request)!;
      const path = `projects/${slug}`;
      const scope = await resolveAuthorizedVaultScope(db, {
        userId: actor.id,
        spaceId,
        permission: "source:write",
        vaultId,
        vaultIds: [vaultId],
        federated: false,
      }).catch(() => null);
      const access = scope?.accessByVault[vaultId];
      if (
        !access ||
        (actor.principalKind === "AGENT_PROCESS" &&
          actor.principalVaultId !== vaultId)
      )
        return reply.code(403).send({ code: "VAULT_ACCESS_DENIED" });
      if (
        !hasPathAccess(actor, spaceId, "source:write", path) ||
        !pathMatchesVaultPrefix(path, access.pathPrefix)
      )
        return reply.code(403).send({ code: "PATH_SCOPE_DENIED" });
      const content = Buffer.from(input.data.map, "base64");
      const map = await unpackCodeMap(content).catch(() => null);
      if (!map) return reply.code(400).send({ code: "CODE_MAP_UNREADABLE" });
      if ("refused" in map)
        return reply
          .code(400)
          .send({ code: "CODE_MAP_REFUSED", part: map.refused });
      const before = (await listMappedProjects(db, [vaultId])).find(
        (project) => project.slug === slug,
      )?.map;
      const saved = await saveCodeMap(db, {
        spaceId,
        vaultId,
        slug,
        commit: map.commit,
        dirty: map.dirty,
        contentHash: createHash("sha256")
          .update(JSON.stringify(map))
          .digest("hex"),
        content,
        files: map.files.length,
        symbols: map.symbols.length,
        principalId: actor.principalId ?? null,
        repositoryUrl: input.data.repositoryUrl ?? null,
        graph: projectCodeGraphIdentity(vaultId, slug),
      });
      await audit(
        db,
        request,
        "project.map",
        "project",
        saved.projectId,
        { vaultId, slug, commit: map.commit, files: map.files.length },
        spaceId,
      );
      const difference =
        before && before.id !== saved.mapId
          ? new CodeMapIndex(map).since(await indexOf(before.id))
          : null;
      return reply.code(saved.created ? 201 : 200).send({
        projectId: saved.projectId,
        slug,
        commit: map.commit,
        files: map.files.length,
        symbols: map.symbols.length,
        changed: difference && {
          added: difference.added.length,
          changed: difference.changed.length,
          removed: difference.removed.length,
        },
      });
    },
  );

  /**
   * What is known of a repository without its map: the commit it is at, said
   * by whoever has it, and that somebody wants the map brought up to date.
   */
  app.post<Route>(
    "/v1/projects/:project/map/state",
    {
      preHandler: [
        requirePermission("knowledge:read"),
        requirePrincipalAction("knowledge:read"),
      ],
    },
    async (request, reply) => {
      const input = z
        .object({
          head: z
            .string()
            .regex(/^[a-f0-9]{40,64}$/u)
            .optional(),
          asked: z.literal(true).optional(),
        })
        .strict()
        .refine((value) => Object.keys(value).length > 0)
        .safeParse(request.body);
      if (!input.success)
        return reply.code(400).send({ code: "INVALID_REQUEST" });
      const { project } = request.params;
      const found = (await reachable(actorOf(request)!)).filter(
        ({ id, slug }) => id === project || slug === project,
      );
      if (found.length !== 1)
        return reply.code(found.length ? 409 : 404).send({
          code: found.length ? "PROJECT_AMBIGUOUS" : "PROJECT_NOT_FOUND",
        });
      await noteProjectState(db, { projectId: found[0]!.id, ...input.data });
      return { id: found[0]!.id };
    },
  );

  /** A person who may bring sources to the whole of a base. */
  async function keeper(
    request: FastifyRequest,
    reply: FastifyReply,
    vaultId: string,
  ): Promise<{ spaceId: string } | null> {
    const actor = actorOf(request);
    if (actor?.principalKind !== "HUMAN") {
      await reply.code(403).send({ code: "PERSON_REQUIRED" });
      return null;
    }
    const spaceId = await readBaseSpace(db, vaultId);
    const scope = spaceId
      ? await resolveAuthorizedVaultScope(db, {
          userId: actor.id,
          spaceId,
          permission: "source:write",
          vaultId,
          vaultIds: [vaultId],
          federated: false,
        }).catch(() => null)
      : null;
    const access = scope?.accessByVault[vaultId];
    if (
      !spaceId ||
      !access ||
      access.pathPrefix !== null ||
      !hasUnrestrictedPathAccess(actor, spaceId, "source:write")
    ) {
      await reply.code(404).send({ code: "VAULT_NOT_FOUND" });
      return null;
    }
    return { spaceId };
  }

  app.post("/v1/projects", async (request, reply) => {
    const input = NewProject.safeParse(request.body);
    if (!input.success || !slugOf(input.data.repositoryUrl))
      return reply.code(400).send({ code: "REPOSITORY_ADDRESS_INVALID" });
    const { vaultId, repositoryUrl } = input.data;
    const kept = await keeper(request, reply, vaultId);
    if (!kept) return reply;
    const slug = slugOf(repositoryUrl);
    const project = await addProject(db, {
      ...kept,
      vaultId,
      slug,
      repositoryUrl: repositoryUrl.replace(/(?:\.git)?\/*$/u, ""),
    });
    if (!project) return reply.code(409).send({ code: "PROJECT_EXISTS" });
    await audit(
      db,
      request,
      "project.add",
      "project",
      project.id,
      { vaultId, slug, repositoryUrl },
      kept.spaceId,
    );
    return reply.code(201).send({ id: project.id, slug });
  });

  app.patch<Route>("/v1/projects/:project", async (request, reply) => {
    const found = await managed(request, reply);
    if (!found) return reply;
    const input = z
      .object({
        repositoryUrl: RepositoryUrl.optional(),
        tickets: z
          .object({
            connectorId: z.string().guid(),
            target: z.string().min(1).max(160),
          })
          .strict()
          .nullable()
          .optional(),
      })
      .strict()
      .refine((value) => Object.keys(value).length > 0)
      .safeParse(request.body);
    if (!input.success)
      return reply.code(400).send({ code: "REPOSITORY_ADDRESS_INVALID" });
    const { repositoryUrl, tickets } = input.data;
    if (
      tickets &&
      !(await ticketPlaces([found.vaultId])).some(
        ({ connectorId, target }) =>
          connectorId === tickets.connectorId && target === tickets.target,
      )
    )
      return reply.code(422).send({ code: "TICKET_CREATE_TARGET_NOT_ALLOWED" });
    if (repositoryUrl)
      await setProjectAddress(db, { projectId: found.id, repositoryUrl });
    if (tickets !== undefined)
      await setProjectTickets(db, { projectId: found.id, tickets });
    await audit(
      db,
      request,
      "project.update",
      "project",
      found.id,
      { slug: found.slug, repositoryUrl, tickets },
      found.spaceId,
    );
    return {
      id: found.id,
      repositoryUrl: repositoryUrl ?? found.repositoryUrl,
      tickets: tickets === undefined ? found.tickets : tickets,
    };
  });

  app.delete<Route>("/v1/projects/:project", async (request, reply) => {
    const found = await managed(request, reply);
    if (!found) return reply;
    await removeProject(db, {
      projectId: found.id,
      spaceId: found.spaceId,
      scopeId: projectCodeGraphIdentity(found.vaultId, found.slug).scopeId,
    });
    await audit(
      db,
      request,
      "project.remove",
      "project",
      found.id,
      { slug: found.slug, vaultId: found.vaultId },
      found.spaceId,
    );
    return { id: found.id };
  });

  /** A repository by its identifier, for whoever looks after its base. */
  async function managed(
    request: FastifyRequest<Route>,
    reply: FastifyReply,
  ): Promise<MappedProject | null> {
    const actor = actorOf(request);
    const found = actor
      ? (await reachable(actor)).find(({ id }) => id === request.params.project)
      : undefined;
    if (!found) {
      await reply.code(404).send({ code: "PROJECT_NOT_FOUND" });
      return null;
    }
    return (await keeper(request, reply, found.vaultId)) ? found : null;
  }

  /** Where the tools connected to these bases may create tickets. */
  async function ticketPlaces(vaultIds: readonly string[]) {
    if (!vaultIds.length) return [];
    return (await listToolConnections(db, { vaultIds })).flatMap(
      ({ id, vaultId, provider, active, writing }) =>
        active && writing?.enabled
          ? writing.targets.map((target) => ({
              vaultId,
              connectorId: id,
              provider,
              target: target.id,
              name: target.name,
            }))
          : [],
    );
  }

  app.get("/v1/projects/maps", read, async (request) => {
    const projects = await reachable(actorOf(request)!);
    const places = await ticketPlaces([
      ...new Set(projects.map(({ vaultId }) => vaultId)),
    ]);
    return {
      ticketPlaces: places,
      projects: projects.map(
        ({ id, slug, vaultId, repositoryUrl, tickets, map }) => {
          const here = places.filter((place) => place.vaultId === vaultId);
          // What someone chose, or else its own issues when it is connected.
          const place = tickets
            ? here.find(
                ({ connectorId, target }) =>
                  connectorId === tickets.connectorId &&
                  target === tickets.target,
              )
            : here.find(
                ({ provider, target }) =>
                  provider === "github" &&
                  repositoryUrl?.toLowerCase() ===
                    `https://github.com/${target}`,
              );
          return {
            id,
            slug,
            vaultId,
            repositoryUrl,
            tickets: place
              ? {
                  connectorId: place.connectorId,
                  provider: place.provider,
                  target: place.target,
                  name: place.name,
                  chosen: Boolean(tickets),
                }
              : null,
            map,
          };
        },
      ),
    };
  });

  app.get<Route>("/v1/projects/:project/map", read, async (request, reply) => {
    const asked = await ask(request, reply, Questions.view);
    if (!asked) return reply;
    const { index, input } = asked;
    const { at } = input;
    if (
      at &&
      !index.files.has(at) &&
      !index.map.files.some(
        ({ path, module }) => module === at || path.startsWith(`${at}/`),
      )
    )
      return reply.code(404).send({ code: "PLACE_NOT_FOUND" });
    const view = index.view(at, { tests: input.tests ?? false });
    const purposes = await purposesOf(asked);
    const module = index.modules.get(at);
    const file = index.files.get(at);
    return answer(asked, "", {
      ...view,
      nodes: view.nodes.map((node) => {
        const purpose = purposes.get(node.id);
        const its =
          node.kind === "module" ? index.modules.get(node.id) : undefined;
        return {
          ...node,
          ...(purpose ? { purpose: purpose.text } : {}),
          ...(its
            ? {
                module: {
                  kind: its.kind,
                  files: its.files,
                  languages: its.languages,
                  technologies: its.technologies,
                },
              }
            : {}),
        };
      }),
      here: {
        ...(purposes.get(at) ? { purpose: purposes.get(at)!.text } : {}),
        ...(module ? { module } : {}),
        ...(file ? { file, usedBy: index.importersOf(at) } : {}),
        ...(at
          ? {}
          : {
              repository: index.map.repository,
              dirty: index.map.dirty,
              files: index.map.files.length,
              symbols: index.map.symbols.length,
              languages: index.map.languages,
              technologies: index.map.technologies,
              gaps: index.map.gaps,
            }),
        ...(at ? { tests: index.testsOf(at) } : {}),
        main: index.important(at, 12).map((symbol) => index.brief(symbol)),
        knowledge: at ? await knowledgeOn(asked, [at]) : [],
      },
    });
  });

  app.get<Route>(
    "/v1/projects/:project/map/overview",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.overview);
      if (!asked) return reply;
      const purposes = await purposesOf(asked);
      return answer(
        asked,
        overviewText(asked.index, purposes, asked.input.tokens),
        { diagram: moduleMermaid(asked.index, purposes) },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/search",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.search);
      if (!asked) return reply;
      const symbols = asked.index.search(asked.input.q, asked.input.limit);
      return answer(asked, searchText(symbols), { symbols });
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/symbol",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.symbol);
      if (!asked) return reply;
      const { index, input } = asked;
      const found = index.resolve(input.ref);
      if (!found.length)
        return reply.code(404).send({
          code: "SYMBOL_NOT_FOUND",
          near: index.search(input.ref, 5).map(({ id }) => id),
        });
      if (found.length > 1) {
        const symbols: SymbolBrief[] = found.map((one) => index.brief(one));
        return answer(asked, choicesText(symbols), { symbols });
      }
      const [symbol] = found;
      const knowledge = await knowledgeOn(asked, [symbol!.name, symbol!.file]);
      return answer(
        asked,
        withKnowledge(symbolText(index, symbol!.id, input.all), knowledge),
        {
          symbol: index.symbol(symbol!),
          knowledge,
        },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/file",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.file);
      if (!asked) return reply;
      const found = asked.index.filesLike(asked.input.path);
      if (!found.length)
        return reply.code(404).send({ code: "PLACE_NOT_FOUND" });
      if (found.length > 1)
        return answer(
          asked,
          `Several files end like that:\n${found.map(({ path }) => `  ${path}`).join("\n")}`,
          { files: found },
        );
      const [file] = found;
      const knowledge = await knowledgeOn(asked, [file!.path]);
      return answer(
        asked,
        withKnowledge(
          fileText(asked.index, file!.path, asked.input.all),
          knowledge,
        ),
        {
          file,
          symbols: asked.index
            .symbolsOf(file!.path)
            .map((symbol) => asked.index.brief(symbol)),
          usedBy: asked.index.importersOf(file!.path),
          knowledge,
        },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/impact",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.impact);
      if (!asked) return reply;
      const { index, input } = asked;
      const impact = index.impact(input.ref, input.depth);
      const places = [...new Set(impact.changed.map(({ file }) => file))];
      const knowledge = places.length
        ? await knowledgeOn(asked, [
            ...places,
            ...places.flatMap((path) => index.files.get(path)?.module ?? []),
          ])
        : [];
      return answer(
        asked,
        withKnowledge(impactText(index, input.ref, input.all), knowledge),
        { impact, knowledge },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/path",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.path);
      if (!asked) return reply;
      const { index, input } = asked;
      const [from, to] = [index.resolve(input.from), index.resolve(input.to)];
      for (const found of [from, to])
        if (found.length !== 1)
          return found.length
            ? answer(asked, choicesText(found), { steps: null })
            : reply.code(404).send({ code: "SYMBOL_NOT_FOUND" });
      const steps = index.path(from[0]!, to[0]!);
      return answer(asked, pathText(steps), { steps });
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/classes",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.classes);
      if (!asked) return reply;
      return answer(
        asked,
        classMermaid(asked.index, asked.input.at, asked.input.all),
        {
          diagram: asked.index.classes(asked.input.at),
        },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/changes",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.changes);
      if (!asked) return reply;
      const maps = await listCodeMaps(db, asked.project.id);
      const { since, all } = asked.input;
      const before = since
        ? maps.find(({ commit }) => commit.startsWith(since))
        : maps[1];
      if (!before)
        return reply.code(404).send({ code: "CODE_MAP_NOT_FOUND", maps });
      const changes = asked.index.since(await indexOf(before.id));
      const list = (what: string, symbols: readonly SymbolBrief[]) =>
        symbols.length
          ? [
              `${what} ${symbols.length}:`,
              ...symbols
                .slice(0, all ? undefined : 60)
                .map(({ name, file, line }) => `  ${name} ${file}:${line}`),
              ...(!all && symbols.length > 60
                ? [`  … ${symbols.length - 60} more`]
                : []),
            ]
          : [];
      return answer(
        asked,
        [
          `From ${before.commit.slice(0, 10)} to ${asked.index.map.commit.slice(0, 10)}`,
          ...list("changed", changes.changed),
          ...list("added", changes.added),
          ...list("removed", changes.removed),
        ].join("\n"),
        { since: before.commit, maps, ...changes },
      );
    },
  );

  app.get<Route>(
    "/v1/projects/:project/map/purposes",
    read,
    async (request, reply) => {
      const asked = await ask(request, reply, Questions.purposes);
      if (!asked) return reply;
      const purposes = await purposesOf(asked);
      return answer(
        asked,
        purposesRequest(asked.index, asked.project.slug, purposes),
        {
          path: purposesPath(asked.project.slug),
          purposes: Object.fromEntries(
            [...purposes].map(([place, { text }]) => [place, text]),
          ),
        },
      );
    },
  );
}
