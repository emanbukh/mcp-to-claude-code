# Deployment Guide

## Coolify Project: iucos

### Gateway (iucos-gateway)
- UUID: zutbhp1inhtichwxz2gtppea
- URL: https://iucos.multiversity.cloud
- Build: Dockerfile (Node 22 Alpine)
- Port: 3000
- Volume: /app/runtime (SQLite + artifacts)

### Hermes (iucos-hermes)
- UUID: dplcs8cnhshrisxrsneyqlpu
- Image: nousresearch/hermes-agent:v2026.9.24
- API: http://hermes-agent-dplcs8cnhshrisxrsneyqlpu:9119

### Environment Variables (Gateway)
- BIND_HOST=0.0.0.0
- MCP_PORT=3000
- TUNNEL_AUTH=true
- LIVE_EXECUTION_ENABLED=false (set true for live tasks)
- ALLOWED_HOSTS=iucos.multiversity.cloud
- HERMES_API_URL=http://hermes-agent-dplcs8cnhshrisxrsneyqlpu:9119
- HERMES_API_KEY=<from Coolify service>
- RUNTIME_DIR=/app/runtime

### Redeploy
Push to main → Coolify auto-deploys (or manual via API)
