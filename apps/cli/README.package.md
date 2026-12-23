# akp-cli

The command line of Architecture Knowledge Platform (AKP), and an MCP server for assistants that start programs. It is a client: it needs the address of an AKP server where you have an account.

```bash
npm install -g akp-cli
akp auth login --server https://akp.example.com
akp ask "How many times is a delivery retried?"
```

For an assistant that starts its MCP servers:

```bash
npx -y akp-cli mcp --server https://akp.example.com
```

`akp --help` lists the commands, and `akp commands --format json` describes them for a program. It needs Node 20 or later.

Signing in opens a page of your AKP where you approve this computer. It works as an agent of yours, which cannot approve proposals; `akp auth login --as-me` uses your own permissions instead. `akp auth logout` disconnects it.

Proprietary software: see LICENSE.
