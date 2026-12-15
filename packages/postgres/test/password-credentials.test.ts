import { describe, expect, it } from "vitest";
import {
  PASSWORD_HASH_PARAMETERS,
  SIGN_IN_THROTTLE_POLICIES,
  hashPassword,
  nextSignInThrottleState,
  normalizeAccountEmail,
  parsePasswordHash,
  passwordPolicyViolations,
  signInLockSeconds,
  signInSubjectHash,
  verifyPassword,
} from "../src/index.js";

describe("local account password hashing", () => {
  it("uses scrypt with N=2^17, r=8, p=1, a 16-byte salt and a 32-byte key", async () => {
    expect(PASSWORD_HASH_PARAMETERS).toMatchObject({
      algorithm: "scrypt",
      logN: 17,
      r: 8,
      p: 1,
      saltBytes: 16,
      keyBytes: 32,
    });
    const encoded = await hashPassword("correct staple battery horse");
    expect(encoded).toMatch(
      /^scrypt\$ln=17,r=8,p=1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/u,
    );
    const parsed = parsePasswordHash(encoded)!;
    expect(parsed.salt).toHaveLength(16);
    expect(parsed.key).toHaveLength(32);
  });

  it("verifies the right password and refuses a wrong one", async () => {
    const encoded = await hashPassword("una frase de paso bastante larga");
    expect(
      await verifyPassword("una frase de paso bastante larga", encoded),
    ).toBe(true);
    expect(
      await verifyPassword("una frase de paso bastante largo", encoded),
    ).toBe(false);
    expect(await verifyPassword("", encoded)).toBe(false);
  });

  it("salts every hash", async () => {
    const first = await hashPassword("the same long password");
    const second = await hashPassword("the same long password");
    expect(first).not.toBe(second);
  });

  it("treats NFKC-equivalent passwords as the same password", async () => {
    const encoded = await hashPassword(
      "ｆｕｌｌｗｉｄｔｈ ｐａｓｓｐｈｒａｓｅ",
    );
    expect(await verifyPassword("fullwidth passphrase", encoded)).toBe(true);
  });

  it("refuses missing, malformed, tampered and out-of-bounds hashes", async () => {
    const encoded = await hashPassword("tamper resistant passphrase");
    expect(await verifyPassword("tamper resistant passphrase", null)).toBe(
      false,
    );
    expect(await verifyPassword("tamper resistant passphrase", "plain")).toBe(
      false,
    );
    const key = encoded.split("$")[3]!;
    const flipped = encoded.replace(
      key,
      (key[0] === "A" ? "B" : "A") + key.slice(1),
    );
    expect(await verifyPassword("tamper resistant passphrase", flipped)).toBe(
      false,
    );
    // Parameters that would make verification cheap or a memory bomb.
    expect(parsePasswordHash(encoded.replace("ln=17", "ln=10"))).toBeNull();
    expect(parsePasswordHash(encoded.replace("ln=17", "ln=24"))).toBeNull();
    expect(parsePasswordHash(encoded.replace("p=1", "p=64"))).toBeNull();
  });
});

describe("password policy", () => {
  it("accepts a long passphrase without composition rules", () => {
    expect(passwordPolicyViolations("tres tigres comen trigo")).toEqual([]);
  });

  it("refuses short, overlong, common and account-derived passwords", () => {
    expect(passwordPolicyViolations("short pass")).toContain(
      "PASSWORD_TOO_SHORT",
    );
    expect(passwordPolicyViolations("x".repeat(257))).toContain(
      "PASSWORD_TOO_LONG",
    );
    expect(passwordPolicyViolations("password1234")).toContain(
      "PASSWORD_TOO_COMMON",
    );
    expect(passwordPolicyViolations("Password2024!!")).toContain(
      "PASSWORD_TOO_COMMON",
    );
    expect(passwordPolicyViolations("qwerty123456789")).toContain(
      "PASSWORD_TOO_COMMON",
    );
    expect(passwordPolicyViolations("abababababab")).toContain(
      "PASSWORD_TOO_COMMON",
    );
    expect(
      passwordPolicyViolations("maria.lopez-is-signing-in", {
        email: "maria.lopez@example.test",
      }),
    ).toContain("PASSWORD_CONTAINS_ACCOUNT_NAME");
  });

  it("counts characters, not bytes", () => {
    expect(passwordPolicyViolations("ñandú camión")).toEqual([]);
    expect(passwordPolicyViolations("ñandúcamión")).toContain(
      "PASSWORD_TOO_SHORT",
    );
  });
});

describe("sign-in throttling", () => {
  const account = SIGN_IN_THROTTLE_POLICIES.ACCOUNT;
  const address = SIGN_IN_THROTTLE_POLICIES.ADDRESS;

  it("locks an account from the fifth failure, doubling up to 15 minutes", () => {
    expect([1, 2, 3, 4].map((n) => signInLockSeconds(n, account))).toEqual([
      0, 0, 0, 0,
    ]);
    expect(signInLockSeconds(5, account)).toBe(30);
    expect(signInLockSeconds(6, account)).toBe(60);
    expect(signInLockSeconds(7, account)).toBe(120);
    expect(signInLockSeconds(10, account)).toBe(900);
    expect(signInLockSeconds(1000, account)).toBe(900);
  });

  it("locks a client address from the twentieth failure", () => {
    expect(signInLockSeconds(19, address)).toBe(0);
    expect(signInLockSeconds(20, address)).toBe(30);
  });

  it("counts consecutive failures and forgets them after an hour of quiet", () => {
    const now = new Date("2026-12-14T10:00:00Z");
    let state = nextSignInThrottleState(null, now, account);
    expect(state).toEqual({ failureCount: 1, lockedUntil: null });
    for (let i = 0; i < 4; i += 1)
      state = nextSignInThrottleState(
        { failureCount: state.failureCount, lastFailureAt: now },
        now,
        account,
      );
    expect(state.failureCount).toBe(5);
    expect(state.lockedUntil?.toISOString()).toBe("2026-12-14T10:00:30.000Z");
    const later = new Date(now.getTime() + 61 * 60 * 1000);
    expect(
      nextSignInThrottleState(
        { failureCount: 9, lastFailureAt: now },
        later,
        account,
      ),
    ).toEqual({ failureCount: 1, lockedUntil: null });
  });

  it("keys an account by its normalized address and separates scopes", () => {
    expect(normalizeAccountEmail("  Ana@Example.TEST ")).toBe(
      "ana@example.test",
    );
    expect(signInSubjectHash("ACCOUNT", "ana@example.test")).toMatch(
      /^[a-f0-9]{64}$/u,
    );
    expect(signInSubjectHash("ACCOUNT", "127.0.0.1")).not.toBe(
      signInSubjectHash("ADDRESS", "127.0.0.1"),
    );
  });
});
