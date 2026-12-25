/** Where a tab keeps an invitation while its person signs in. */
export const WAITING = "akp.invitation";

/** The page a tab goes back to once its person has signed in. */
const RETURN_TO = "akp.return-to";
const PAGES = /^\/(?:invitacion|conectar(?:\?codigo=[A-Za-z-]{8,9})?)$/u;

export function rememberPage(path: string): void {
  if (PAGES.test(path)) window.sessionStorage.setItem(RETURN_TO, path);
}

/** The page to go back to, once: it is forgotten as it is read. */
export function takeRememberedPage(): string | null {
  const path = window.sessionStorage.getItem(RETURN_TO);
  window.sessionStorage.removeItem(RETURN_TO);
  return path && PAGES.test(path) ? path : null;
}
