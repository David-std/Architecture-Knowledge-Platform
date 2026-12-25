import { NextResponse } from "next/server";
import { akpRaw } from "../../../lib/api";
import { QUESTIONS, questionRoute, type Question } from "../../../lib/code-map";

const isQuestion = (value: string | null): value is Question =>
  value !== null && Object.hasOwn(QUESTIONS, value);

/** The questions of the code screen, asked as the signed-in person. */
export async function GET(request: Request) {
  const values = new URL(request.url).searchParams;
  const project = values.get("proyecto");
  const question = values.get("pregunta");
  if (!project || !isQuestion(question))
    return NextResponse.json({ code: "INVALID_REQUEST" }, { status: 400 });
  const answer = await akpRaw(questionRoute(project, question, values));
  return new Response(answer.body, {
    status: answer.status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}
