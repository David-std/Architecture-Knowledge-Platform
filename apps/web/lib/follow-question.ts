import type { AnswerResult } from "./answer";
import type { KeptQuestion } from "./ask-server";

/**
 * How a question that was sent stands, or null when there is nothing new. The
 * server may not know it: the connection was cut before it arrived. Then it is
 * sent again, and its identifier keeps it from being answered twice.
 */
export async function followQuestion(
  question: Record<string, unknown>,
  ask: (question: Record<string, unknown>) => Promise<AnswerResult>,
): Promise<AnswerResult | null> {
  try {
    const got = await fetch(`/api/ask?id=${String(question.questionId)}`);
    if (got.status === 404) return await ask(question);
    return got.ok ? ((await got.json()) as KeptQuestion).result : null;
  } catch {
    return null;
  }
}
