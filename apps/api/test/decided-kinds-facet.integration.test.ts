import { createHash, randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { type SearchRequest } from "@akp/contracts";
import { Postgres } from "@akp/postgres";
import { queryKnowledge } from "../src/retrieval/query-knowledge.js";

const databaseUrl = process.env.DATABASE_URL;

type Case = "decided" | "proposed" | "stale" | "otherKind" | "otherVault";

const sha = (value: string) => createHash("sha256").update(value).digest("hex");

interface Fixture {
  organizationId: string;
  spaceId: string;
  vaultId: string;
  otherVaultId: string;
  revision: string;
  documents: Record<Case, string>;
  sources: Record<Case, string>;
}

function fixture(): Fixture {
  const ids = () => ({
    decided: randomUUID(),
    proposed: randomUUID(),
    stale: randomUUID(),
    otherKind: randomUUID(),
    otherVault: randomUUID(),
  });
  return {
    organizationId: randomUUID(),
    spaceId: randomUUID(),
    vaultId: randomUUID(),
    otherVaultId: randomUUID(),
    revision: `decided-kinds-${randomUUID()}`,
    documents: ids(),
    sources: ids(),
  };
}

async function seed(db: Postgres, f: Fixture): Promise<void> {
  await db.pool.query(
    `insert into organizations(id,slug,name) values($1,$2,'Decided kinds')`,
    [f.organizationId, `decided-kinds-${f.organizationId.slice(0, 8)}`],
  );
  await db.pool.query(
    `insert into spaces(id,organization_id,slug,name,visibility,knowledge_repo_path)
     values($1,$2,$3,'Decided kinds space','PRIVATE',$4)`,
    [
      f.spaceId,
      f.organizationId,
      `decided-kinds-${f.spaceId.slice(0, 8)}`,
      `C:/akp/decided-kinds/${f.spaceId}`,
    ],
  );
  for (const vaultId of [f.vaultId, f.otherVaultId]) {
    await db.pool.query(
      `insert into vaults(id,space_id,canonical_path,name,read_only,current_revision,
                          vault_key,local_path,visibility,enabled)
       values($1,$2,$3,'Decided kinds vault',true,$4,$5,$3,'PRIVATE',true)`,
      [
        vaultId,
        f.spaceId,
        `C:/akp/decided-kinds/${vaultId}`,
        f.revision,
        `decided-${vaultId.slice(0, 8)}`,
      ],
    );
    await db.pool.query(
      `insert into vault_index_revisions(space_id,vault_id,corpus_revision,lexical_revision,
         vector_revision,graph_revision,context_pack_revision,status,warnings)
       values($1,$2,$3,$3,$3,$3,$3,'CONSISTENT','[]'::jsonb)`,
      [f.spaceId, vaultId, f.revision],
    );
  }
  const cases: Case[] = [
    "decided",
    "proposed",
    "stale",
    "otherKind",
    "otherVault",
  ];
  for (const key of cases) {
    const vaultId = key === "otherVault" ? f.otherVaultId : f.vaultId;
    const body = `Retention procedure ${key}: archive the ledger after review.`;
    const sourceHash = sha(`source-${key}-${f.spaceId}`);
    await db.pool.query(
      `insert into sources(id,space_id,vault_id,title,source_uri,sha256,byte_size,object_key)
       values($1,$2,$3,$4,$5,$6,10,$7)`,
      [
        f.sources[key],
        f.spaceId,
        vaultId,
        `Source ${key}`,
        `upload://${key}`,
        sourceHash,
        `objects/${sourceHash}`,
      ],
    );
    await db.pool.query(
      `insert into knowledge_documents(id,space_id,vault_id,path,external_id,aliases,title,
         type,lifecycle,trust_tier,current_revision,body_cache,frontmatter,layer,
         content_hash,token_estimate,raw_links)
       values($1,$2,$3,$4,$5,'{}',$6,'concept','ACTIVE','HUMAN_REVIEWED',$7,$8,
              '{}'::jsonb,'concept',$9,20,'[]'::jsonb)`,
      [
        f.documents[key],
        f.spaceId,
        vaultId,
        `docs/retention-${key}.md`,
        `DOC-${key.toUpperCase()}`,
        `Retention procedure ${key}`,
        f.revision,
        body,
        sha(body),
      ],
    );
    await db.pool.query(
      `insert into knowledge_units(id,document_id,space_id,vault_id,unit_key,unit_type,
         heading_path,body,content_hash,corpus_revision,lifecycle,trust_tier,source_ids,
         token_estimate,parent_unit_id,document_revision,permissions,locator,
         structural_order,container_only,embedding_eligible)
       values($1,$2,$3,$4,$5,'PARAGRAPH',$6,$7,$8,$9,'ACTIVE','HUMAN_REVIEWED','{}',
              20,null,$9,'{}'::jsonb,'{}'::jsonb,1,false,true)`,
      [
        randomUUID(),
        f.documents[key],
        f.spaceId,
        vaultId,
        `${key}-unit`,
        [`Retention procedure ${key}`],
        body,
        sha(body),
        f.revision,
      ],
    );
    const evidenceId = randomUUID();
    await db.pool.query(
      `insert into evidence(id,space_id,vault_id,source_id,locator,content_hash,review_status)
       values($1,$2,$3,$4,'{}'::jsonb,$5,'ACCEPTED')`,
      [evidenceId, f.spaceId, vaultId, f.sources[key], sha(body)],
    );
    await db.pool.query(
      `insert into document_evidence(document_id,evidence_id) values($1,$2)`,
      [f.documents[key], evidenceId],
    );
    // A machine proposal of "runbook" for every source: it must never count.
    await db.pool.query(
      `insert into source_classifications(source_id,source_hash,classifier_key,profile_hash,
         space_id,provider_kind,model,prompt_version,outcome,selected)
       values($1,$2,$3,'profile',$4,'OLLAMA_LOCAL','local','v1','CLASSIFIED',
              '{runbook}')`,
      [f.sources[key], sourceHash, sha(`classifier-${key}`), f.spaceId],
    );
    const decision =
      key === "decided" || key === "otherVault"
        ? { hash: sourceHash, kinds: ["runbook"] }
        : key === "stale"
          ? { hash: sha(`previous-revision-${key}`), kinds: ["runbook"] }
          : key === "otherKind"
            ? { hash: sourceHash, kinds: ["decision"] }
            : null;
    if (decision)
      await db.pool.query(
        `insert into source_classification_decisions(source_id,source_hash,kinds,note)
         values($1,$2,$3::text[],'Reviewed')`,
        [f.sources[key], decision.hash, decision.kinds],
      );
  }
}

async function cleanup(db: Postgres, f: Fixture): Promise<void> {
  const vaults = [f.vaultId, f.otherVaultId];
  await db.pool.query(
    "delete from knowledge_units where vault_id=any($1::uuid[])",
    [vaults],
  );
  await db.pool.query(
    "delete from knowledge_documents where vault_id=any($1::uuid[])",
    [vaults],
  );
  await db.pool.query("delete from evidence where vault_id=any($1::uuid[])", [
    vaults,
  ]);
  await db.pool.query("delete from sources where vault_id=any($1::uuid[])", [
    vaults,
  ]);
  await db.pool.query(
    "delete from vault_index_revisions where vault_id=any($1::uuid[])",
    [vaults],
  );
  await db.pool.query("delete from vaults where id=any($1::uuid[])", [vaults]);
  await db.pool.query("delete from spaces where id=$1", [f.spaceId]);
  await db.pool.query("delete from organizations where id=$1", [
    f.organizationId,
  ]);
}

function request(f: Fixture): SearchRequest {
  return {
    query: "retention procedure",
    spaceId: f.spaceId,
    vaultId: f.vaultId,
    vaultIds: [],
    federated: false,
    types: [],
    minimumTrust: "MACHINE_SUPPORTED",
    mode: "SOURCE_BACKED",
    limit: 20,
  };
}

describe("decided source kinds as a search facet", () => {
  it.skipIf(!databaseUrl)(
    "keeps only documents backed by a source a reviewer decided, for its current revision, as a requested kind",
    async () => {
      if (!databaseUrl) return;
      const f = fixture();
      const db = new Postgres(databaseUrl);
      try {
        await seed(db, f);
        const ids = async (decidedSourceKinds?: string[]) =>
          new Set(
            (
              await queryKnowledge(db, request(f), {
                ...(decidedSourceKinds ? { decidedSourceKinds } : {}),
              })
            ).map((hit) => hit.documentId),
          );

        const unfiltered = await ids();
        expect(unfiltered).toEqual(
          new Set([
            f.documents.decided,
            f.documents.proposed,
            f.documents.stale,
            f.documents.otherKind,
          ]),
        );

        // Proposal-only, stale-decision and other-kind sources are excluded;
        // the decided document in another vault stays outside the scope.
        expect(await ids(["runbook"])).toEqual(new Set([f.documents.decided]));
        expect(await ids(["runbook", "decision"])).toEqual(
          new Set([f.documents.decided, f.documents.otherKind]),
        );
        expect(await ids(["glossary"])).toEqual(new Set());
      } finally {
        await cleanup(db, f).catch(() => undefined);
        await db.close();
      }
    },
  );
});
