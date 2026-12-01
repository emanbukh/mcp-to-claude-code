---
name: node-runner-auth
description: Node runner must use Claude subscription login (not API key) on Haiku; gateway endpoints need tokens
metadata:
  node_type: memory
  type: feedback
  originSessionId: 8b9b56f6-7087-4c49-a145-56bb58702e88
  modified: 2026-11-29T05:11:31.032Z
---

The IUCos node runner (`scripts/node-runner.mjs`) runs Claude Code via the machine's Claude **login**, never an ANTHROPIC_API_KEY, and defaults to **Haiku**. "Claude" tasks = Claude Code; DeepSeek is only for Hermes.

**Why:** user said "for claude we want to use claude code by authentication" and "use haiku for the runner". `--bare` forces API-key auth, so it was replaced by `--strict-mcp-config --setting-sources project --disable-slash-commands`.

**How to apply:** start the runner with `IUCOS_NODE_TOKEN` from Keychain `iucos-node-runner-token`; don't reintroduce `--bare` or API keys. Hermes delegation from node-runner tasks is not implemented yet (as of 2026-11-29). See [[infra-map]].
