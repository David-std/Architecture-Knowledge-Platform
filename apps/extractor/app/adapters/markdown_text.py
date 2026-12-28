"""Rows written as the text that the shared text parser reads back."""

from __future__ import annotations


def markdown_table(rows: list[list[str]], *, header: bool) -> str:
    """Without a header the rows stay plain lines: the first row is not
    presented as something it is not."""

    lines = [
        " | ".join(" ".join(cell.split()).replace("|", "\\|") for cell in row)
        for row in rows
    ]
    if header and rows and len(rows[0]) > 1:
        lines = [f"| {line} |" for line in lines]
        lines.insert(1, "|" + " --- |" * len(rows[0]))
    return "\n".join(lines)
