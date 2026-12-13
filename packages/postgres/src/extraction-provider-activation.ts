import type { Postgres } from "./index.js";

/**
 * Durable extraction provider activation, per media type, from the worker's
 * provider task journal (`ingest_job_events`). Each extractor attempt counts
 * once. Only the media type, the selected adapter name and booleans are read;
 * no source URI, path, text or actor leaves the database.
 */
export interface ExtractionProviderActivationRow {
  media_type: string | null;
  provider: string | null;
  attempts: number;
  succeeded: number;
  failed: number;
  fallback: number;
  ocr_requested: number;
}

export async function readExtractionProviderActivation(
  db: Postgres,
  scope?: { spaceIds: readonly string[]; vaultIds: readonly string[] },
): Promise<ExtractionProviderActivationRow[]> {
  const result = await db.pool.query<ExtractionProviderActivationRow>(
    `
    with attempts as (
      select e.job_id,
             e.payload->>'attempt' attempt,
             max(e.payload->>'mediaType')
               filter (where e.event_type='PROVIDER_TASK_STARTED') media_type,
             max(e.payload->>'selectedAdapter')
               filter (where e.event_type='PROVIDER_TASK_SUCCEEDED') provider,
             bool_or(e.event_type='PROVIDER_TASK_SUCCEEDED') succeeded,
             bool_or(e.event_type='PROVIDER_TASK_FAILED') failed,
             bool_or(e.event_type='PROVIDER_TASK_SUCCEEDED'
                     and (e.payload->>'fallback')='true') fallback,
             bool_or(e.event_type='PROVIDER_TASK_STARTED'
                     and (e.payload->>'ocrRequested')='true') ocr_requested
        from ingest_job_events e
        join ingest_jobs j on j.id=e.job_id
       where e.event_type in ('PROVIDER_TASK_STARTED',
                              'PROVIDER_TASK_SUCCEEDED',
                              'PROVIDER_TASK_FAILED')
         and ($1::uuid[] is null or j.space_id=any($1::uuid[]))
         and ($2::uuid[] is null or j.vault_id=any($2::uuid[]))
       group by e.job_id,e.payload->>'attempt'
    )
    select media_type,provider,
           count(*)::int attempts,
           count(*) filter (where succeeded)::int succeeded,
           count(*) filter (where failed and not succeeded)::int failed,
           count(*) filter (where fallback)::int fallback,
           count(*) filter (where ocr_requested)::int ocr_requested
      from attempts
     group by media_type,provider
     order by media_type nulls last,provider nulls last
    `,
    [scope ? [...scope.spaceIds] : null, scope ? [...scope.vaultIds] : null],
  );
  return result.rows;
}
