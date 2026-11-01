# S2 integrated SOURCE E5 candidate retrieval — 2026-10-31

## Integration, not a second RAG

The opt-in multilingual E5 index is a derived semantic ranking channel over the **same immutable `source_projection_units` written by normal SOURCE ingestion**. It never creates an alternative evidence corpus, a `knowledge_document`, a reviewed claim, an independent Search engine, or a new Writer.

```text
Authenticated ingest -> raw SOURCE + structured artifact
    -> faithful Markdown -> source_projection_units
        -> lexical index
        -> optional, pinned local E5 embedding projection (same unit IDs)
Authenticated Search / Context
    -> current actor source:read + whole-vault authorization
    -> lexical pair/anchor ranking + E5 cosine ranking
    -> bounded rank fusion + existing full artifact/Markdown/unit SHA checks
    -> SOURCE candidate-only references (ContextPacket) -> native Writer audit
    -> separately enforced original-byte custody + optional Reader
    -> candidate claim diagnostics, never automatic production admission
```

The existing `LocalSemanticEmbeddingAdapter` provides 384-dimensional, L2-normalized, role-prefixed embeddings (query vs passage) with model revision pinned by `LOCAL_MULTILINGUAL_E5_SMALL_DESCRIPTOR`. A profile SHA-256 derived from that entire descriptor is stored on each source embedding and its activation state; query and indexing use the **same descriptor digest**.

## Runtime changes

- Migration `095_source_projection_e5_embeddings.sql` introduces one unit-attached vector table and a per-artifact activation table, both foreign-keyed to SOURCE revisions.
- `indexSourceProjectionE5` in `@akp/indexing` is the **single materializer** for fresh Worker ingestion and existing-source backfill. It writes `ready=false` before updating, hashes and joins each original unit body, and only activates when exactly every projected unit is covered by the matching model/profile.
- The normal Worker calls this materializer during `NORMALIZING` when `AKP_SOURCE_VECTOR_ENABLED=true`; lexical/reviewed-knowledge indexing remains separate and unchanged. The backfill script invokes the same implementation, not a new benchmark indexer.
- `runAuthorizedSourceDiscovery`, already called by `/v1/search`, `/v1/context` and `/v1/source-passages/search`, performs E5 query embedding and bounded rank fusion **only when the entire currently authorized source corpus is complete**. Missing, non-current, partially embedded or otherwise incompatible sources disable the vector channel for the request, preserving the previous lexical ordering.
- Every vector hit is re-fetched through the same SQL source scopes and original artifact/unit verification used by lexical candidates. E5 cannot confer `HUMAN_REVIEWED` trust or canonical citation authority.
- Model load/inference errors fall back to lexical retrieval; the local model is restricted to cached files on the API side, avoiding implicit model downloads from authorized source traffic.

## Reproducible evaluation boundary

- Laboratory: disposable `akp-s2-eval` PostgreSQL, MinIO and extractor, verified raw original SHA package, 12 SOURCE artifacts under `REVIEW_REQUIRED`.
- E5 source index: **12 complete artifacts, 4,502/4,502 vector rows**, all joined to exact existing SOURCE `unit_key` and `body_sha256`. A restart/re-run of the Rust original was idempotent (`reused=true`).
- Prior lexical authenticated 120-case baseline: `docs/architecture/s2-http-originals-evaluation-20261031.md`, original proposed quotation coverage@20 54/120 (EN 31/60, ES 23/60); no vector generations then.
- Hybrid benchmark is run using the existing `scripts/s2-http-source-recall.py` over the **same corpus and questions** with `AKP_SOURCE_VECTOR_ENABLED=true`; persist per-case results only under git-ignored `reports/local/`.
- All metrics concern machine-extracted SOURCE **candidate recall**, not independently adjudicated semantic correctness or finalized Writer answers. Only independently checked claims can become an answer correctness numerator.
- Node 25 was used on this local Windows machine; project CI must revalidate on its supported Node 24 range.

## Activation and backfill

```powershell
# Requires all usual normal Worker configuration and source artifact DB.
$env:AKP_SOURCE_VECTOR_ENABLED = 'true'
$env:AKP_LOCAL_FILES_ONLY = '1'
# For explicitly scoped local-only backfill of already extracted SOURCE units:
$env:AKP_SOURCE_E5_VAULT_ID = '<authorized-local-vault-uuid>'
pnpm exec tsx scripts/source-e5-backfill.ts
```

Never point the backfill script at a remote database: it rejects non-loopback database hosts. The evaluator's API token and original source files reside exclusively in the git-ignored local run directory.

## Pending

- Compare complete lexical and E5 hybrid top 1/5/10/20 by EN/ES with **both gains and losses** and HTTP p50/p95.
- Check whether top-6 ContextPacket references and actual claim audits improve, instead of treating raw candidate recall as an accepted answer.
- Fix cases where the correct source consists of multiple small adjacent units or non-literal RST/HTML source mappings; do not weaken the original-source identity and revocation checks.
- Get independent atomic claim and citation gold before reporting a new answer precision or replacing the previous 15/120 correctly resolved baseline.
