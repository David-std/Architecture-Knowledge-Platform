/**
 * How AKP is, and how much of the model work left for connected assistants
 * waits for the one that asks. Without permission for that work, or with an
 * API that does not have it, only the status.
 */
export async function platformStatus(
  api: (path: string) => Promise<unknown>,
): Promise<unknown> {
  const [status, work] = await Promise.all([
    api("/v1/status"),
    api("/v1/model-tasks").catch(() => null),
  ]);
  const tasks = (work as { tasks?: Array<{ role: string; taken: boolean }> })
    ?.tasks;
  if (!Array.isArray(tasks) || !status || typeof status !== "object")
    return status;
  const waiting: Record<string, number> = {};
  for (const { role, taken } of tasks)
    if (!taken) waiting[role] = (waiting[role] ?? 0) + 1;
  return {
    ...status,
    modelWorkWaiting: waiting,
    ...(Object.keys(waiting).length
      ? {
          modelWorkNext:
            "Tell your person, and take it with akp_next_model_task when they want it done.",
        }
      : {}),
  };
}
