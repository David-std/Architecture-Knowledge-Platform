/** A file as it is kept: what it says of itself, and what is read. */
export interface FileParts {
  head: string;
  body: string;
}

export function fileParts(content: string): FileParts {
  const head =
    /^---\r?\n[\s\S]*?\n---[ \t]*\r?\n(?:\r?\n)*/u.exec(content)?.[0] ?? "";
  return { head, body: content.slice(head.length) };
}

const headingOf = (body: string) => /^#[ \t]+(.+?)[ \t]*$/mu.exec(body)?.[1];
const TITLE = /^title:[ \t]*(.*)$/mu;
const plain = (value: string) => value.trim().replace(/^(["'])(.*)\1$/u, "$2");

/**
 * The file with its new text. The title is written twice, in the head and as
 * the first heading: when they were the same they go on being the same.
 */
export function withBody({ head, body }: FileParts, next: string): string {
  const before = headingOf(body);
  const after = headingOf(next);
  const title = TITLE.exec(head)?.[1];
  const same =
    before && after && title !== undefined && plain(title) === before;
  return `${same ? head.replace(TITLE, () => `title: ${JSON.stringify(after)}`) : head}${next.trimEnd()}\n`;
}

const HELD = /^(?:lifecycle|status):[ \t]*["']?archived["']?[ \t]*$/imu;

/** Whether the file says that it no longer holds. */
export const isRetired = (content: string): boolean =>
  HELD.test(fileParts(content).head.replace(/\r/gu, ""));

/** The same file, once it holds again. */
export const restored = (content: string): string =>
  retired(content).replace("\nstatus: ARCHIVED\n", "\nstatus: ACTIVE\n");

/** The file as one that no longer holds: it is kept, and not found. */
export function retired(content: string): string {
  const { head, body } = fileParts(content);
  const kept = head.replace(/^(?:lifecycle|status):[^\n]*\n/gmu, "");
  return head
    ? `${kept.replace(/\n---[ \t]*\r?\n/u, "\nstatus: ARCHIVED\n---\n")}${body}`
    : `---\nstatus: ARCHIVED\n---\n\n${body}`;
}

export const nameOf = (content: string, path: string): string => {
  const { head, body } = fileParts(content);
  return (
    plain(TITLE.exec(head)?.[1] ?? "") ||
    headingOf(body) ||
    path.split("/").pop()!.replace(/\.md$/u, "")
  );
};
