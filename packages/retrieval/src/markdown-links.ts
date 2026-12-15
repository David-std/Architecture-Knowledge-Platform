function normalizeLinkPath(input: string): string {
  return input.replaceAll("\\", "/");
}

/**
 * Local targets of standard Markdown links (`[text](../dir/file.md)`), for
 * relating documents that link to each other by relative path rather than by
 * wikilink. Web, mail and data links, same-page anchors and images are
 * skipped; a query or fragment is dropped and percent-escapes are decoded.
 */
export function parseMarkdownDocumentLinks(body: string): string[] {
  const targets: string[] = [];
  const regex =
    /(?<!!)\[[^\]\n]*\]\(\s*(?:<([^>\n]+)>|([^)\s]+))(?:\s+"[^"\n]*")?\s*\)/g;
  for (const match of body.matchAll(regex)) {
    const raw = (match[1] ?? match[2])?.trim() ?? "";
    if (!raw || raw.startsWith("#") || /^[a-z][a-z0-9+.-]*:/i.test(raw))
      continue;
    const target = raw.split(/[?#]/)[0] ?? "";
    if (!target) continue;
    let decoded = target;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      decoded = target;
    }
    targets.push(normalizeLinkPath(decoded.replace(/\.md$/i, "")));
  }
  return [...new Set(targets)];
}

/** Targets of Obsidian wikilinks and embeds, without alias or heading. */
export function parseWikiLinks(body: string): string[] {
  const targets: string[] = [];
  const regex = /!?\[\[([^\]|#]+)(?:#[^\]|]+)?(?:\|[^\]]+)?\]\]/g;
  for (const match of body.matchAll(regex)) {
    const target = match[1]?.trim();
    if (target) targets.push(normalizeLinkPath(target.replace(/\.md$/i, "")));
  }
  return [...new Set(targets)];
}
