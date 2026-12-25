# Python evaluation tools

Offline Python tools that reproduce, audit and score the recorded S2 retrieval and answer evaluations. None of them runs in the API, worker or extractor. Their inputs are frozen evaluation packages or private captures kept under ignored `reports/local/`; nothing here grants source support, admits evidence or changes a release gate.

The scripts and their synthetic tests live together in this folder, so each test loads its script by file name. Run every test from the repository root:

```powershell
pnpm evaluation:python:test
```

Four tests need optional third-party packages that are not part of the default toolchain: `haystack-ai`, `qdrant-client` and `snowballstemmer`. Install them in an isolated virtual environment when you need those comparisons; without them those tests error at import and the rest still run.

Before this folder existed, the same files lived directly under `scripts/` (and the WP-04 review tools under `scripts/s2-esa/`). Historical documents and the experiment ledger cite those older paths.
