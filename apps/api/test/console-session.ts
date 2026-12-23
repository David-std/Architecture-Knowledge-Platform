import type { FastifyInstance } from "fastify";
import { expect } from "vitest";
import { hashPassword, type Postgres } from "@akp/postgres";

/** Someone at the console: their cookies and CSRF token. */
export interface ConsoleSession {
  cookie: string;
  csrf: string;
}

export async function createAccount(
  db: Postgres,
  person: { email: string; name: string; password: string },
): Promise<string> {
  const result = await db.pool.query<{ id: string }>(
    `insert into users(email,display_name,password_hash,password_updated_at)
     values($1,$2,$3,now()) returning id`,
    [person.email, person.name, await hashPassword(person.password)],
  );
  return result.rows[0]!.id;
}

export async function signInAtConsole(
  app: FastifyInstance,
  person: { email: string; password: string },
): Promise<ConsoleSession> {
  const response = await app.inject({
    method: "POST",
    url: "/v1/auth/sign-in/password",
    payload: person,
  });
  expect(response.statusCode, response.body).toBe(201);
  const cookies = [response.headers["set-cookie"]].flat().map(String);
  const value = (name: string) =>
    cookies
      .find((cookie) => cookie.startsWith(`${name}=`))!
      .split(";")[0]!
      .slice(name.length + 1);
  return {
    cookie: `akp_session=${value("akp_session")}`,
    csrf: decodeURIComponent(value("akp_csrf")),
  };
}

/** Calls the API as a person at the console, with a bearer token, or as nobody. */
export async function callApi(
  app: FastifyInstance,
  who: ConsoleSession | string | null,
  method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
  url: string,
  payload?: object | Buffer,
) {
  const response = await app.inject({
    method,
    url,
    ...(payload ? { payload } : {}),
    headers: {
      ...(Buffer.isBuffer(payload)
        ? { "content-type": "application/octet-stream" }
        : {}),
      ...(typeof who === "string"
        ? { authorization: `Bearer ${who}` }
        : who
          ? { cookie: who.cookie, "x-csrf-token": who.csrf }
          : {}),
    },
  });
  return { status: response.statusCode, body: response.json() };
}
