"""The visible text of an HTML page, block by block and once each."""

from __future__ import annotations

from bs4.element import NavigableString, PreformattedString, Tag

from .markdown_text import markdown_table

_HEADINGS = {"h1", "h2", "h3", "h4", "h5", "h6"}
# Elements that start and end a line of their own.
_BLOCKS = _HEADINGS | {
    "address", "article", "aside", "blockquote", "body", "caption", "center",
    "dd", "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption",
    "figure", "footer", "form", "header", "hr", "html", "legend", "li", "main",
    "menu", "nav", "ol", "p", "pre", "section", "summary", "table", "tbody",
    "td", "tfoot", "th", "thead", "tr", "ul",
}  # fmt: skip


def _own_rows(table: Tag) -> list[Tag]:
    return [row for row in table.find_all("tr") if row.find_parent("table") is table]


def _table_text(table: Tag) -> str | None:
    """A table of data as text, or ``None`` when it only lays the page out."""

    if table.find("table") is not None:
        return None
    rows = [
        [
            " ".join(cell.get_text(" ").split())
            for cell in row.find_all(["td", "th"], recursive=False)
        ]
        for row in _own_rows(table)
    ]
    rows = [row for row in rows if any(row)]
    if not rows or max(len(row) for row in rows) < 2:
        return None
    first = _own_rows(table)[0].find_all(["td", "th"], recursive=False)
    return markdown_table(rows, header=bool(first) and all(c.name == "th" for c in first))


def html_blocks(root: Tag) -> list[str]:
    blocks: list[str] = []
    inline: list[str] = []
    prefix = ""

    def flush() -> None:
        nonlocal prefix
        lines = [" ".join(line.split()) for line in "".join(inline).split("\n")]
        inline.clear()
        text = "\n".join(line for line in lines if line)
        if not text:
            return
        if prefix:
            text = prefix + text.replace("\n", " ")
            prefix = ""
        blocks.append(text)

    def walk(node: Tag) -> None:
        nonlocal prefix
        for child in node.children:
            if isinstance(child, NavigableString):
                if not isinstance(child, PreformattedString):
                    inline.append(" ".join(f"_{child}_".split())[1:-1])
                continue
            if not isinstance(child, Tag):
                continue
            if child.name == "br":
                inline.append("\n")
                continue
            if child.name not in _BLOCKS:
                walk(child)
                continue
            flush()
            if child.name == "pre":
                code = child.get_text().strip("\n")
                if code.strip():
                    fence = "~~~" if "```" in code else "```"
                    blocks.append(f"{fence}\n{code}\n{fence}")
                prefix = ""
                continue
            table = _table_text(child) if child.name == "table" else None
            if table is not None:
                caption = child.find("caption")
                if caption is not None:
                    walk(caption)
                    flush()
                blocks.append(table)
                prefix = ""
                continue
            if child.name in _HEADINGS:
                prefix = "#" * int(child.name[1:]) + " "
            elif child.name == "li":
                prefix = "- "
            walk(child)
            flush()
            if child.name in _HEADINGS or child.name == "li":
                prefix = ""

    walk(root)
    flush()
    return blocks
