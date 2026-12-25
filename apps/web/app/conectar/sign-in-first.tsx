"use client";

import { useEffect } from "react";
import { rememberPage } from "../../lib/return-to";

/** Goes to sign in, and has the console come back here afterwards. */
export function SignInFirst({ path }: { path: string }) {
  useEffect(() => {
    rememberPage(path);
    window.location.replace("/login");
  }, [path]);
  return null;
}
