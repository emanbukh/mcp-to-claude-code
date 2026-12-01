---
name: infra-map
description: "Where the user's repos, Coolify apps, Gitea and local secrets live (MacBook + Mac mini setup)"
metadata:
  node_type: memory
  type: reference
  originSessionId: 8b9b56f6-7087-4c49-a145-56bb58702e88
  modified: 2026-11-29T05:11:27.481Z
---

- **Coolify**: https://app.coolify.io (cloud-managed; server IP 187.53.136.40). Projects incl. `iucos`, `RW-Wira`. Key UUIDs: iucos-gateway app `zutbhp1inhtichwxz2gtppea` (https://iucos.multiversity.cloud), iucos-hermes service `dplcs8cnhshrisxrsneyqlpu` (DeepSeek; its ANTHROPIC_API_KEY is empty), wira-hermes app `ueiluaxa4alhfdipmkunyz2i`, wira-web app `sbb1ppj3y1qvqajcu53lkfsi`, gitea service `arppwkuvhnudtjmsrlwontb7`.
- **Gitea**: https://git.multiversity.cloud, user `emanbukhori`. Repos: `rw-hermes` (→ ~/rw-hermes), `wira-web` (→ ~/wira-work/wira-web), `businessos` (→ ~/businessos, private). Credential in macOS Keychain (git credential-osxkeychain).
- **GitHub**: user `emanbukh`; `mcp-to-claude-code` (IUCos gateway, deploys to Coolify), `rw`.
- **Keychain items (MacBook)**: `iucos-mcp-auth-token` (gateway MCP_AUTH_TOKEN), `iucos-node-runner-token` (NODE_RUNNER_TOKEN / runner IUCOS_NODE_TOKEN).
- Wira creds: `~/.wira/credentials.env` built by `~/rw-hermes/scripts/wira_creds_pull.py`, bootstrapped from `~/.supabase/rw-hermes-credentials.env` (copied from wira-hermes Coolify env).
- Hermes bots/gateway must NOT run on the MacBook (Telegram polling conflict). See [[node-runner-auth]].
