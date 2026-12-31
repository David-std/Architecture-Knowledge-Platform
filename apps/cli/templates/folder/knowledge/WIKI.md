---
id: wiki-rules
type: procedure
---

# The wiki

The sources are read once and well, and what they say is kept in short pages that are corrected as others arrive. Questions are answered from the pages. It is the LLM Wiki of Andrej Karpathy; the folders and formats are ours.

- `knowledge/wiki/`: one subject for each page.
- `knowledge/index.md`: one line for each page.

## Pages

The file name and the `id` are the same, in `kebab-case`. The `id` stays even if the file is renamed.

```markdown
---
id: delivery-retries
type: concept
sources: ["[[sources/provider-contract]]"]
---

# Delivery retries

A delivery is retried three times ([contract, section 4](../sources/provider-contract.md)).

Related: [[delivery-states]]
```

- Each statement has its source beside it. What you deduce is marked as deduced.
- Keep exceptions, dates and who it applies to. Two cases that differ go apart: joining them is the usual mistake.
- `[[page]]` joins one page to another. In the index, use ordinary links.
- Do not make a page for its own sake. Add the sources that are used, not all there are.

## When it grows

Every source added reads the index again, so each one costs more than the one before. Near a hundred pages, group the index by subject, with a file for each, and give the assistant a search over the files. If several people correct the same pages at once, some must not see part of it, or approvals have to be kept, the folder is falling short: say so.

## Commands

| Command | For                                               |
| ------- | ------------------------------------------------- |
| `/add`  | Bring a source into the pages                     |
| `/ask`  | Answer from the pages, saying where it comes from |
