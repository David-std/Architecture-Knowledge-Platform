import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { CompilationPlan } from "@akp/compiler";
import { GitKnowledgeStore, repositoryPublicationKey } from "@akp/git-store";
import { Postgres } from "@akp/postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  completeWaitingImages,
  requestImageReading,
} from "../src/image-reading.js";
import type { JsonModel } from "../src/model-json.js";
import {
  completeWaitingPages,
  requestPageReadings,
  type PageReadingMetadata,
  type PageToRead,
} from "../src/page-reading.js";
import {
  closeProposalsWithNothingNew,
  takeUpLateModels,
} from "../src/late-models.js";
import { completeWaitingRelations } from "../src/relation-completion.js";
import { proposeEntityRelations } from "../src/relation-extraction.js";

const databaseUrl = process.env.DATABASE_URL;
const db = new Postgres(databaseUrl ?? "postgres://unused.invalid/akp_it_test");
const spaceId = randomUUID();
const vaultId = randomUUID();
const sourceId = randomUUID();
const text = "Payments uses Redis. Redis is a cache.";
let repository: string;
let store: GitKnowledgeStore;

const plan: CompilationPlan = {
  sourceId,
  corpusRevision: "r1",
  disposition: "NEW",
  summary: "draft",
  proposedChanges: [
    {
      path: "10-sources/payments.md",
      operation: "CREATE",
      content: `---\nid: SRC-PAY\ntitle: Payments\nsource_id: ${sourceId}\n---\n\n# Payments\n\n${text}\n`,
      reasons: ["machine draft"],
      evidenceIds: [],
    },
  ],
  impactedDocumentIds: [],
  conflicts: [],
  probes: [],
};

/** A proposal that went on while an assistant had its relations. */
async function waitingReview(): Promise<{ id: string; taskId: string }> {
  const proposed = await proposeEntityRelations(
    db,
    {
      spaceId,
      vaultId,
      sourceId,
      title: "Payments",
      sourceText: text,
      residency: "EXTERNAL_ALLOWED",
      costPolicy: "NO_PAID",
    },
    plan,
  );
  expect(proposed.metadata).toMatchObject({ status: "WAITING" });
  // The proposal did not wait.
  expect(proposed.plan).toEqual(plan);
  const id = randomUUID();
  const base = await store.revision();
  const branch = await store.createDraftBranch(id, base);
  await store.writeDraftFile(
    plan.proposedChanges[0]!.path,
    plan.proposedChanges[0]!.content,
  );
  const head = await store.commitAll("draft", "t", "t@example.test");
  await db.pool.query(
    `insert into reviews(id,space_id,vault_id,branch_name,base_commit,
       head_commit,status,impact_manifest,validation_report)
     values($1,$2,$3,$4,$5,$6,'PENDING',$7::jsonb,'{}'::jsonb)`,
    [
      id,
      spaceId,
      vaultId,
      branch,
      base,
      head,
      JSON.stringify({
        ...plan,
        compilation: { relationExtraction: proposed.metadata },
      }),
    ],
  );
  return { id, taskId: proposed.metadata!.taskId! };
}

const complete = () =>
  completeWaitingRelations(db, {
    repositoryPath: repository,
    repositoryKey: repositoryPublicationKey(repository),
    authorName: "t",
    authorEmail: "t@example.test",
  });
const answer = (taskId: string, value: object) =>
  db.pool.query(
    "update model_tasks set answer=$2::jsonb,answered_at=now() where id=$1",
    [taskId, JSON.stringify(value)],
  );
const read = async (id: string) =>
  (
    await db.pool.query(
      "select status,branch_name,head_commit,impact_manifest from reviews where id=$1",
      [id],
    )
  ).rows[0]!;

beforeAll(async () => {
  if (!databaseUrl) return;
  repository = await mkdtemp(path.join(tmpdir(), "akp-relations-"));
  store = new GitKnowledgeStore(repository);
  await store.ensureRepository("t", "t@example.test");
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     select $1,id,$2,'Relations','PRIVATE',$2 from organizations
      where slug='local'`,
    [spaceId, `relations-${spaceId}`],
  );
  await db.pool.query(
    `insert into vaults(
       id,space_id,canonical_path,name,read_only,current_revision,vault_key,
       local_path)
     values($1,$2,$3,$4,true,'rev-1',$4,$3)`,
    [vaultId, spaceId, `/relations/${vaultId}`, `relations-${vaultId}`],
  );
  await db.pool.query(
    `insert into space_model_roles(space_id,role,provider_kind,model)
     values($1,'RELATION_EXTRACTOR','ASSISTANT','assistant')`,
    [spaceId],
  );
});
afterAll(async () => {
  if (!databaseUrl) return;
  await db.pool
    .query("delete from spaces where id=$1", [spaceId])
    .catch(() => undefined);
  await db.pool.end();
  await rm(repository, { recursive: true, force: true });
});

describe.skipIf(!databaseUrl)("what an ingested picture shows", () => {
  const picture = randomUUID();
  const sha256 = "e".repeat(64);
  const described =
    "A diagram.\n\n- Web -> API: orders\n- API -> Queue: events\n<!-- akp-locator: page=9 -->";

  /** A proposal of a picture, with what text recognition read of it. */
  async function pictureReview(): Promise<{
    id: string;
    metadata: Awaited<ReturnType<typeof requestImageReading>>;
  }> {
    const metadata = await requestImageReading(db, {
      spaceId,
      vaultId,
      sourceId: picture,
      title: "Containers.png",
      mediaType: "image/png",
      residency: "EXTERNAL_ALLOWED",
      costPolicy: "PAID_ALLOWED",
    });
    const [change] = plan.proposedChanges;
    const id = randomUUID();
    const jobId = randomUUID();
    const base = await store.revision();
    const branch = await store.createDraftBranch(id, base);
    const content = `---\nid: SRC-PIC\ntitle: Containers\nsource_id: ${picture}\n---\n\n# Containers\n\n## Machine extract\n\nW3b\n`;
    await store.writeDraftFile("10-sources/containers.md", content);
    const head = await store.commitAll("draft", "t", "t@example.test");
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,state,source_uri,payload,stage_outputs)
       values($1,$2,$3,'REVIEW_REQUIRED','x','{}'::jsonb,$4::jsonb)`,
      [jobId, spaceId, vaultId, JSON.stringify({ sourceId: picture })],
    );
    await db.pool.query(
      `insert into reviews(id,space_id,vault_id,branch_name,base_commit,
         head_commit,status,impact_manifest,validation_report)
       values($1,$2,$3,$4,$5,$6,'PENDING',$7::jsonb,'{}'::jsonb)`,
      [
        id,
        spaceId,
        vaultId,
        branch,
        base,
        head,
        JSON.stringify({
          ...plan,
          sourceId: picture,
          proposedChanges: [
            { ...change, path: "10-sources/containers.md", content },
          ],
          jobId,
          compilation: { imageReading: metadata },
        }),
      ],
    );
    return { id, metadata };
  }
  const objects = {
    exists: async () => ({ key: "k", sha256 }) as never,
    get: async () => Readable.from([Buffer.from("png")]),
  };
  const look = (createModel?: () => JsonModel) =>
    completeWaitingImages(db, objects, {
      repositoryPath: repository,
      repositoryKey: repositoryPublicationKey(repository),
      authorName: "t",
      authorEmail: "t@example.test",
      ...(createModel ? { createModel } : {}),
    });
  const contentOf = async (id: string): Promise<string> =>
    (await read(id)).impact_manifest.proposedChanges[0].content;
  const choose = (kind: string) =>
    db.pool.query(
      `insert into space_model_roles(space_id,role,provider_kind,model)
       values($1,'IMAGE_READER',$2,'some-model')
       on conflict(space_id,role) do update
         set provider_kind=excluded.provider_kind,model=excluded.model`,
      [spaceId, kind],
    );

  beforeAll(async () => {
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,source_uri,media_type,sha256,
         object_key,title,byte_size)
       values($1,$2,$3,'x','image/png',$4,'k','Containers.png',3)`,
      [picture, spaceId, vaultId, sha256],
    );
  });

  it("is written by the assistant that saw it, before what was recognised", async () => {
    await choose("ASSISTANT");
    await db.pool.query(
      "update space_model_roles set model='assistant' where space_id=$1 and role='IMAGE_READER'",
      [spaceId],
    );
    const { id, metadata } = await pictureReview();
    expect(metadata).toMatchObject({ status: "WAITING" });
    const task = await db.pool.query(
      "select image_source_id from model_tasks where id=$1",
      [metadata!.taskId],
    );
    expect(task.rows[0].image_source_id).toBe(picture);
    expect(await look()).toEqual({ completed: 0, empty: 0 });
    await answer(metadata!.taskId!, {
      description: described,
      lookAtOriginal: true,
      why: "The arrows cross:\n read them there.",
    });
    expect(await look()).toEqual({ completed: 1, empty: 0 });
    const content = await contentOf(id);
    expect(content.indexOf("Web -> API: orders")).toBeGreaterThan(0);
    expect(content.indexOf("Web -> API")).toBeLessThan(
      content.indexOf("## Machine extract"),
    );
    expect(content).toContain(
      'look_at_original: PICTURE\nlook_at_original_why: "The arrows cross: read them there."\n---',
    );
    // Nothing it writes can pass for a place in the original.
    expect(content).not.toContain("akp-locator: page=9");
  });

  it("is looked at by the model of the space when it has one", async () => {
    await choose("ANTHROPIC");
    await db.pool.query(
      "update space_model_roles set credential_env='ANTHROPIC_API_KEY' where space_id=$1 and role='IMAGE_READER'",
      [spaceId],
    );
    const { id, metadata } = await pictureReview();
    expect(metadata).toEqual({ status: "WAITING", model: "some-model" });
    const seen: unknown[] = [];
    const model: JsonModel = {
      identity: { providerKind: "ANTHROPIC", model: "some-model" },
      complete: async (...given) => {
        seen.push(given[3]);
        return { description: described, lookAtOriginal: false };
      },
    };
    expect(await look(() => model)).toEqual({ completed: 1, empty: 0 });
    expect(seen).toEqual([
      { mediaType: "image/png", data: Buffer.from("png").toString("base64") },
    ]);
    expect(await contentOf(id)).toContain("API -> Queue: events");
    expect(await contentOf(id)).not.toContain("look_at_original");
  });
});

describe.skipIf(!databaseUrl)("the pages that were not read well", () => {
  const book = randomUUID();
  const content = `---\nid: SRC-BOOK\ntitle: Book\nsource_id: ${book}\nlook_at_pages: {"NO_TEXT":[3],"READ_WITH_DOUBTS":[2]}\n---\n\n# Book\n\n## Machine extract\n\n<!-- akp-locator: page=1 -->\nRight.\n\n<!-- akp-locator: page=2 -->\nTota1 l20 eur.\n\n<!-- akp-locator: page=3 -->\nWriting that could not be read.\n\n## Extraction uncertainty\n\nDraft.\n`;
  const asked: PageToRead[] = [
    { page: 3, found: "UNREADABLE", text: "" },
    { page: 2, found: "DOUBTFUL", text: "Tota1 l20 eur." },
  ];
  const request = () =>
    requestPageReadings(db, {
      spaceId,
      vaultId,
      sourceId: book,
      title: "Book.pdf",
      mediaType: "application/pdf",
      residency: "EXTERNAL_ALLOWED",
      costPolicy: "PAID_ALLOWED",
      pages: asked,
    });
  const choose = (kind: string, model: string, credential: string | null) =>
    db.pool.query(
      `insert into space_model_roles(space_id,role,provider_kind,model,credential_env)
       values($1,'IMAGE_READER',$2,$3,$4)
       on conflict(space_id,role) do update
         set provider_kind=excluded.provider_kind,model=excluded.model,
             credential_env=excluded.credential_env`,
      [spaceId, kind, model, credential],
    );
  async function bookReview(pageReading: PageReadingMetadata) {
    const id = randomUUID();
    const jobId = randomUUID();
    const base = await store.revision();
    const branch = await store.createDraftBranch(id, base);
    await store.writeDraftFile("10-sources/book.md", content);
    const head = await store.commitAll("draft", "t", "t@example.test");
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,state,source_uri,payload,stage_outputs)
       values($1,$2,$3,'REVIEW_REQUIRED','x','{}'::jsonb,$4::jsonb)`,
      [jobId, spaceId, vaultId, JSON.stringify({ sourceId: book })],
    );
    await db.pool.query(
      `insert into reviews(id,space_id,vault_id,branch_name,base_commit,
         head_commit,status,impact_manifest,validation_report)
       values($1,$2,$3,$4,$5,$6,'PENDING',$7::jsonb,'{}'::jsonb)`,
      [
        id,
        spaceId,
        vaultId,
        branch,
        base,
        head,
        JSON.stringify({
          ...plan,
          sourceId: book,
          proposedChanges: [
            { ...plan.proposedChanges[0], path: "10-sources/book.md", content },
          ],
          jobId,
          compilation: { pageReading },
        }),
      ],
    );
    return id;
  }
  const pass = (createModel?: () => JsonModel) =>
    completeWaitingPages(
      db,
      {
        exists: async () => {
          throw new Error("NOT_ASKED");
        },
        get: async () => Readable.from([]),
      },
      {
        repositoryPath: repository,
        repositoryKey: repositoryPublicationKey(repository),
        authorName: "t",
        authorEmail: "t@example.test",
        extractorUrl: "http://unused.invalid",
        extractorToken: "unused",
        ...(createModel ? { createModel } : {}),
        pictureOf: async (page) => ({
          mediaType: "image/png",
          data: `page ${page}`,
        }),
      },
    );
  const draftOf = async (id: string) => {
    const { impact_manifest: manifest } = await read(id);
    return {
      change: manifest.proposedChanges[0] as {
        content: string;
        reasons: string[];
      },
      reading: manifest.compilation.pageReading as PageReadingMetadata,
    };
  };

  beforeAll(async () => {
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,source_uri,media_type,sha256,
         object_key,title,byte_size)
       values($1,$2,$3,'x','application/pdf',$4,'k','Book.pdf',3)`,
      [book, spaceId, vaultId, "d".repeat(64)],
    );
  });

  it("say what is drawn on a page whose words are right", async () => {
    await choose("ANTHROPIC", "some-model", "ANTHROPIC_API_KEY");
    const reading = (await requestPageReadings(db, {
      spaceId,
      vaultId,
      sourceId: book,
      title: "Book.pdf",
      mediaType: "application/pdf",
      residency: "EXTERNAL_ALLOWED",
      costPolicy: "PAID_ALLOWED",
      pages: [
        { page: 1, found: "DRAWING", text: "Right." },
        { page: 2, found: "DRAWING", text: "" },
      ],
    }))!;
    const id = await bookReview(reading);
    const prompts: string[] = [];
    const model: JsonModel = {
      identity: { providerKind: "ANTHROPIC", model: "some-model" },
      complete: async (system) => {
        prompts.push(system);
        // The words are not its business, whatever it says of them.
        return prompts.length === 1
          ? {
              textIsRight: false,
              text: "Client -> Queue: order",
              lookAtPage: false,
            }
          : { textIsRight: true, text: "", lookAtPage: false };
      },
    };
    expect(await pass(() => model)).toEqual({ completed: 1, empty: 0 });
    expect(prompts[0]).toContain("what is drawn");
    const { change, reading: after } = await draftOf(id);
    expect(after).toMatchObject({
      status: "PROPOSED",
      pages: [
        { page: 1, outcome: "DESCRIBED" },
        { page: 2, outcome: "RIGHT" },
      ],
    });
    expect(change.content).toContain("Client -> Queue: order");
    expect(change.reasons.join(" ")).toContain("what is drawn on pages 1");
  });

  it("wait for the assistant, each with its page, and enter together", async () => {
    await choose("ASSISTANT", "assistant", null);
    const reading = (await request())!;
    expect(reading.status).toBe("WAITING");
    const tasks = await db.pool.query(
      "select id,image_source_id,image_page,material from model_tasks where id=any($1::uuid[]) order by image_page",
      [reading.pages.map(({ taskId }) => taskId)],
    );
    expect(tasks.rows).toMatchObject([
      { image_source_id: book, image_page: 2 },
      { image_source_id: book, image_page: 3 },
    ]);
    expect(tasks.rows[0].material).toContain("Tota1 l20 eur.");
    const id = await bookReview(reading);
    await answer(tasks.rows[0].id, {
      textIsRight: false,
      text: "Total: 120 €",
      lookAtPage: false,
    });
    // One is not all of them: the proposal changes once, and not for each.
    expect(await pass()).toEqual({ completed: 0, empty: 0 });
    await answer(tasks.rows[1].id, {
      textIsRight: false,
      text: "A handwritten plan of the site.",
      lookAtPage: true,
      why: "Its measures are drawn.",
    });
    expect(await pass()).toEqual({ completed: 1, empty: 0 });
    const { change, reading: after } = await draftOf(id);
    expect(after).toMatchObject({
      status: "PROPOSED",
      pages: [
        { page: 3, outcome: "CORRECTED", look: true },
        { page: 2, outcome: "CORRECTED" },
      ],
    });
    const order = [
      "Tota1 l20 eur.",
      "Total: 120 €",
      "Writing that could not be read.",
      "A handwritten plan of the site.",
      "Look at page 3 itself",
      "## Extraction uncertainty",
    ].map((part) => change.content.indexOf(part));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((one, two) => one - two)).toEqual(order);
    expect(change.content).toContain('look_at_pages: {"MORE_THAN_TEXT":[3]}');
    expect(change.reasons.at(-1)).toContain("pages 3, 2");
    expect(await pass()).toEqual({ completed: 0, empty: 0 });
  });

  it("are read by the model of the space when it has one", async () => {
    await choose("ANTHROPIC", "some-model", "ANTHROPIC_API_KEY");
    const id = await bookReview((await request())!);
    const seen: string[] = [];
    const model: JsonModel = {
      identity: { providerKind: "ANTHROPIC", model: "some-model" },
      complete: async (_system, user, _schema, image) => {
        seen.push(image!.data);
        if (image!.data === "page 3") throw new Error("MODEL_PROVIDER_503");
        expect(user).toContain("Tota1 l20 eur.");
        return { textIsRight: true, text: "", lookAtPage: false };
      },
    };
    // A service that is down for a while is asked again later, and the other
    // pages do not wait for it.
    expect(await pass(() => model)).toEqual({ completed: 0, empty: 1 });
    expect(await pass(() => model)).toEqual({ completed: 1, empty: 0 });
    expect(seen).toEqual(["page 3", "page 2"]);
    expect((await draftOf(id)).reading).toMatchObject({
      status: "WAITING",
      pages: [
        { page: 3, tries: 1 },
        { page: 2, outcome: "RIGHT" },
      ],
    });
    expect(await pass(() => model)).toEqual({ completed: 0, empty: 0 });
    for (let tries = 1; tries <= 4; tries += 1) {
      await db.pool.query(
        `update reviews set impact_manifest=jsonb_set(impact_manifest,
           '{compilation,pageReading,pages,0,nextAt}',
           to_jsonb('2020-01-01T00:00:00Z'::text)) where id=$1`,
        [id],
      );
      await pass(() => model);
    }
    expect(seen.length).toBe(6);
    const { change, reading } = await draftOf(id);
    expect(reading).toMatchObject({
      status: "NONE",
      pages: [
        { page: 3, outcome: "FAILED" },
        { page: 2, outcome: "RIGHT" },
      ],
    });
    // The one nobody could read still has to be looked at.
    expect(change.content).toBe(
      content.replace(
        '{"NO_TEXT":[3],"READ_WITH_DOUBTS":[2]}',
        '{"NO_TEXT":[3]}',
      ),
    );
  });

  it("are said to be there when nobody looks at pages", async () => {
    await db.pool.query(
      "delete from space_model_roles where space_id=$1 and role='IMAGE_READER'",
      [spaceId],
    );
    expect(await request()).toEqual({
      status: "NOT_CONFIGURED",
      pages: [
        { page: 3, found: "UNREADABLE" },
        { page: 2, found: "DOUBTFUL" },
      ],
    });
  });
});

describe.skipIf(!databaseUrl)("a model chosen after the proposal", () => {
  const scan = randomUUID();
  const hash = `${"e".repeat(32)}${scan.replaceAll("-", "")}`;
  const options = () => ({
    repositoryPath: repository,
    repositoryKey: repositoryPublicationKey(repository),
    authorName: "t",
    authorEmail: "t@example.test",
  });
  const compilationOf = async (id: string) =>
    (await read(id)).impact_manifest.compilation;
  const locator = { kind: "source" as const, source_hash: hash, path: "x" };

  async function review(compilation: object): Promise<string> {
    const id = randomUUID();
    const jobId = randomUUID();
    const artifactId = randomUUID();
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,source_uri,media_type,sha256,
         object_key,title,byte_size)
       values($1,$2,$3,'x','application/pdf',$4,'k','Scan.pdf',3)
       on conflict do nothing`,
      [scan, spaceId, vaultId, hash],
    );
    const page = (number: number, status: string) => ({
      page: number,
      locator: { ...locator, kind: "page", page: number },
      metadata: { status },
    });
    await db.pool.query(
      `insert into source_artifacts(id,source_id,kind,object_key,source_hash,
         extractor,extractor_version,quality,artifact_schema_version,
         configuration_hash,structured_content_hash,document_artifact,
         source_markdown,source_markdown_hash,source_markdown_renderer_version)
       values($1,$2,'document-artifact','k',$3,'rapidocr',$6,'HIGH','1.0',
              $3,$3,$4,$5,
              encode(sha256(convert_to($5,'UTF8')),'hex'),'1.0')`,
      [
        artifactId,
        scan,
        hash,
        JSON.stringify({
          source_id: scan,
          source_hash: hash,
          media_type: "application/pdf",
          extractor: "rapidocr",
          extractor_version: artifactId,
          configuration: {},
          pages: [page(1, "READ"), page(2, "DOUBTFUL")],
          blocks: [
            {
              id: "b",
              kind: "paragraph",
              text: "Tota1 l20 eur.",
              locator: { ...locator, kind: "paragraph", page: 2 },
            },
          ],
        }),
        text,
        artifactId,
      ],
    );
    await db.pool.query(
      `insert into ingest_jobs(id,space_id,vault_id,state,source_uri,payload,stage_outputs)
       values($1,$2,$3,'REVIEW_REQUIRED','x','{}'::jsonb,$4::jsonb)`,
      [
        jobId,
        spaceId,
        vaultId,
        JSON.stringify({
          sourceId: scan,
          extracted: { source_artifact_id: artifactId },
        }),
      ],
    );
    await db.pool.query(
      `insert into reviews(id,space_id,vault_id,branch_name,base_commit,
         head_commit,status,impact_manifest,validation_report,created_at)
       values($1,$2,$3,'b','c','d','PENDING',$4::jsonb,'{}'::jsonb,
              now()-interval '1 hour')`,
      [
        id,
        spaceId,
        vaultId,
        JSON.stringify({ ...plan, sourceId: scan, jobId, compilation }),
      ],
    );
    return id;
  }

  it("does its work on it, once, without adding the file again", async () => {
    await db.pool.query("delete from space_model_roles where space_id=$1", [
      spaceId,
    ]);
    const id = await review({
      pageReading: {
        status: "NOT_CONFIGURED",
        pages: [{ page: 2, found: "DOUBTFUL" }],
      },
    });
    expect(await takeUpLateModels(db, options())).toEqual({ taken: 0 });
    await db.pool.query(
      `insert into space_model_roles(space_id,role,provider_kind,model)
       values($1,'IMAGE_READER','ASSISTANT','assistant'),
             ($1,'RELATION_EXTRACTOR','ASSISTANT','assistant')`,
      [spaceId],
    );
    expect(await takeUpLateModels(db, options())).toEqual({ taken: 1 });
    const { pageReading, relationExtraction } = await compilationOf(id);
    expect(pageReading).toMatchObject({
      status: "WAITING",
      pages: [{ page: 2, found: "DOUBTFUL" }],
    });
    expect(relationExtraction.status).toBe("WAITING");
    const tasks = await db.pool.query(
      "select material from model_tasks where id=any($1::uuid[]) order by role",
      [[pageReading.pages[0].taskId, relationExtraction.taskId]],
    );
    expect(tasks.rows[0].material).toContain("Tota1 l20 eur.");
    expect(tasks.rows[1].material).toContain(text);
    expect(await takeUpLateModels(db, options())).toEqual({ taken: 0 });
    // A model that could not be used is tried again when the choice changes.
    await db.pool.query(
      `update reviews set impact_manifest=jsonb_set(impact_manifest,
         '{compilation,relationExtraction,status}','"FAILED"') where id=$1`,
      [id],
    );
    expect(await takeUpLateModels(db, options())).toEqual({ taken: 0 });
    await db.pool.query(
      "update space_model_roles set updated_at=now()+interval '1 second' where space_id=$1",
      [spaceId],
    );
    expect(await takeUpLateModels(db, options())).toEqual({ taken: 1 });
  });

  afterAll(() =>
    db.pool.query(
      "delete from space_model_roles where space_id=$1 and role='IMAGE_READER'",
      [spaceId],
    ),
  );

  it("leaves nothing to review when it had nothing to add", async () => {
    const waits = await review({
      sameAsDocument: true,
      pageReading: { status: "WAITING", pages: [] },
    });
    const same = await review({
      sameAsDocument: true,
      pageReading: { status: "NONE", pages: [] },
    });
    expect(await closeProposalsWithNothingNew(db)).toEqual({ closed: 1 });
    expect((await read(same)).status).toBe("REJECTED");
    expect((await read(waits)).status).toBe("PENDING");
  });
});

describe.skipIf(!databaseUrl)(
  "relations found by an assistant after the proposal",
  () => {
    it("enter the pending draft, and only what the text says", async () => {
      const { id, taskId } = await waitingReview();
      expect(await complete()).toEqual({ completed: 0, empty: 0 });
      await answer(taskId, {
        relations: [
          { subject: "Payments", relation: "uses", object: "Redis" },
          { subject: "Payments", relation: "uses", object: "Kafka" },
        ],
        definitions: [{ term: "Redis", quote: "Redis is a cache." }],
      });
      const before = await read(id);
      expect(await complete()).toEqual({ completed: 1, empty: 0 });
      const after = await read(id);
      expect(after.head_commit).not.toBe(before.head_commit);
      const { content } = after.impact_manifest.proposedChanges[0];
      expect(content).toContain("Payments | uses | Redis");
      expect(content).toContain("Redis | Redis is a cache.");
      expect(content).not.toContain("Kafka");
      expect(
        await store.showFile(after.head_commit, "10-sources/payments.md"),
      ).toBe(content.trimEnd());
      // Once is enough.
      expect(await complete()).toEqual({ completed: 0, empty: 0 });
    });

    it("leave alone a proposal that somebody already decided", async () => {
      const { id, taskId } = await waitingReview();
      await db.pool.query("update reviews set status='REJECTED' where id=$1", [
        id,
      ]);
      await answer(taskId, {
        relations: [{ subject: "Payments", relation: "uses", object: "Redis" }],
      });
      const before = await read(id);
      expect(await complete()).toEqual({ completed: 0, empty: 0 });
      expect((await read(id)).head_commit).toBe(before.head_commit);
    });
  },
);
