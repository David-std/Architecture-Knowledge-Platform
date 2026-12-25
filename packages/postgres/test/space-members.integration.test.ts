import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { Postgres, addSpaceMember } from "../src/index.js";

const databaseUrl = process.env.DATABASE_URL;
const spaceId = "00000000-0000-0000-0000-000000000003";

describe("adding a person to a space", () => {
  it.skipIf(!databaseUrl)(
    "creates the account once, records each role once and refuses an unknown space",
    async () => {
      if (!databaseUrl) return;
      const db = new Postgres(databaseUrl);
      const email = `Member-${randomUUID()}@Example.test`;
      try {
        const added = await addSpaceMember(db, {
          email,
          displayName: "  Ana Member ",
          spaceId,
          role: "CONTRIBUTOR",
        });
        expect(added).toMatchObject({
          email: email.toLowerCase(),
          spaceId,
          role: "CONTRIBUTOR",
          accountCreated: true,
          membershipCreated: true,
        });

        const again = await addSpaceMember(db, {
          email: email.toUpperCase(),
          displayName: "Ana Member",
          spaceId,
          role: "CONTRIBUTOR",
        });
        expect(again).toMatchObject({
          userId: added.userId,
          accountCreated: false,
          membershipCreated: false,
        });

        const reviewer = await addSpaceMember(db, {
          email,
          displayName: "Ana Member",
          spaceId,
          role: "REVIEWER",
        });
        expect(reviewer).toMatchObject({
          userId: added.userId,
          accountCreated: false,
          membershipCreated: true,
        });

        const rows = await db.pool.query<{
          display_name: string;
          password_hash: string | null;
          roles: string[];
        }>(
          `select u.display_name,u.password_hash,
                  array_agg(m.role order by m.role) as roles
             from users u join memberships m on m.user_id=u.id
            where u.id=$1 group by u.id`,
          [added.userId],
        );
        expect(rows.rows[0]).toEqual({
          display_name: "Ana Member",
          password_hash: null,
          roles: ["CONTRIBUTOR", "REVIEWER"],
        });

        await expect(
          addSpaceMember(db, {
            email: `other-${randomUUID()}@example.test`,
            displayName: "Nobody",
            spaceId: randomUUID(),
            role: "VIEWER",
          }),
        ).rejects.toThrow("SPACE_NOT_FOUND");
        await expect(
          addSpaceMember(db, {
            email: "not-an-address",
            displayName: "Nobody",
            spaceId,
            role: "VIEWER",
          }),
        ).rejects.toThrow("ACCOUNT_EMAIL_INVALID");
      } finally {
        await db.close();
      }
    },
  );
});
