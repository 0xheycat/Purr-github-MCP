<p align="center">
  <img src="assets/logo.jpg" alt="Purr GitHub MCP" width="680" />
</p>

<p align="center">
  <strong>Zero-dependency, edge-native GitHub MCP server with OAuth 2.1 + PKCE and 40 full GitHub tools.</strong><br/>
  Built for <strong>ChatGPT Web</strong>, <strong>Claude Web &amp; Desktop</strong>, <strong>Cursor</strong>, <strong>Codex</strong>, <strong>Gemini CLI</strong>, <strong>Notion</strong>, and any MCP client — runs under <strong>10ms CPU</strong> on Cloudflare Workers Free Tier and deploys anywhere.
</p>

<p align="center">
  <img alt="dependencies" src="https://img.shields.io/badge/dependencies-0-10B981?style=flat-square" />
  <img alt="tools" src="https://img.shields.io/badge/GitHub%20tools-40-7C3AED?style=flat-square" />
  <img alt="edge" src="https://img.shields.io/badge/Cloudflare%20Workers-%3C10ms%20CPU-F38020?style=flat-square&logo=cloudflare&logoColor=white" />
  <img alt="auth" src="https://img.shields.io/badge/auth-OAuth%202.1%20%2B%20PKCE%20%2B%20PAT-111827?style=flat-square" />
  <img alt="runtime" src="https://img.shields.io/badge/Node.js-20%2B%20%7C%20Edge-3C873A?style=flat-square&logo=node.js&logoColor=white" />
  <a href="https://github.com/0xheycat/Purr-github-MCP/actions/workflows/prodseal.yml"><img alt="ProdSeal" src="https://img.shields.io/github/actions/workflow/status/0xheycat/Purr-github-MCP/prodseal.yml?style=flat-square&label=ProdSeal" /></a>
  <img alt="license" src="https://img.shields.io/badge/license-MIT-09090B?style=flat-square" />
</p>

---

## Why Purr GitHub MCP v2?

- **Zero dependencies, single-process, < 10ms CPU:** 100% Web Standard APIs (`fetch`, `crypto.subtle`, `DecompressionStream`). No child-process wrapper, no persistent disk volume, no external npm packages.
- **Universal OAuth 2.1 + PKCE S256 (Stateless):** Full RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration (`/oauth/register`), AES-256-GCM encrypted stateless tokens, optional GitHub App browser login, and legacy Bearer / direct GitHub PAT passthrough.
- **2–3 Env Vars Instead of 43:** Auto-detects `PUBLIC_BASE_URL` and OAuth endpoints from incoming requests; auto-derives encryption keys from `SERVER_TOKEN`. Zero env vars needed in PAT passthrough mode.
- **All 40 GitHub Tools Preserved, Zero Overguarding:** Keeps essential safety (auth, path traversal, `.env`/private-key blocks, high-confidence live secret detection) without blocking normal workflows, lockfiles, branch names, or repo creation.

---

## One-Click Multi-Platform Deploy

Deploy for free on your favorite edge or container platform:

| Platform | Free Tier | Deploy Shortcut | Notes |
| :--- | :--- | :--- | :--- |
| **Cloudflare Workers** | 100k req/day · `<10ms` CPU | [![Deploy to Cloudflare Workers](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/0xheycat/Purr-github-MCP) | Zero cold start, uses `wrangler.toml` (`src/worker.js`) |
| **Render** | Free Web Service | [![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/0xheycat/Purr-github-MCP) | Uses `render.yaml` Blueprint |
| **Railway** | Free Trial / Hobby | [![Deploy on Railway](https://railway.com/button.svg)](https://railway.com/template?repo=https://github.com/0xheycat/Purr-github-MCP) | Uses hardened non-root `Dockerfile` |
| **Koyeb** | Free Nano Service | [![Deploy to Koyeb](https://www.koyeb.com/static/images/deploy/button.svg)](https://app.koyeb.com/deploy?type=git&repository=github.com/0xheycat/Purr-github-MCP&branch=main&name=purr-github-mcp) | Auto-detects `Dockerfile` or `npm start` |
| **Fly.io** | Pay-as-you-go / Micro | `fly launch --no-deploy && fly deploy` | Uses `fly.toml` (256MB, auto-stop idle) |
| **Docker** | Self-hosted | `docker build -t purr-github-mcp . && docker run -p 3000:3000 --env-file .env purr-github-mcp` | Non-root `USER node` + `HEALTHCHECK` |
| **Local Node.js** | Free | `git clone https://github.com/0xheycat/Purr-github-MCP.git && cd Purr-github-MCP && npm start` | Zero `npm install` needed |

### Cloudflare Workers CLI Quickstart

```bash
git clone https://github.com/0xheycat/Purr-github-MCP.git
cd Purr-github-MCP
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put SERVER_TOKEN
npx wrangler deploy
```

Your MCP endpoint is live at `https://purr-github-mcp.<your-subdomain>.workers.dev/mcp`.

---

## Architecture

```mermaid
flowchart LR
  Clients["ChatGPT Web · Claude Web/Desktop<br/>Cursor · Codex · Gemini CLI · Notion"] --> Edge["Web-Standard Fetch Core (src/app.js)<br/>OAuth 2.1 + PKCE · DCR · Bearer · PAT"]
  Edge --> CF["Cloudflare Workers (src/worker.js)<br/><10ms CPU · Stateless AES-256-GCM"]
  Edge --> Node["Node.js / Docker (src/index.js)<br/>Single Process · Zero Disk"]
  Edge --> Tools["40 GitHub Tools<br/>Read (16) · Write (13) · PR & Verify (11)"]
  Tools --> GH["GitHub REST & GraphQL API"]
```

---

## Minimal Environment Configuration

Only set what you need — everything else has smart defaults and auto-detects from the request host.

| Variable | Required? | Default | Purpose |
| :--- | :---: | :--- | :--- |
| `GITHUB_TOKEN` | Owner / OAuth mode | — | Owner GitHub PAT used for `SERVER_TOKEN` and Owner OAuth sessions |
| `SERVER_TOKEN` | Owner / OAuth mode | — | Private Bearer token and master secret for stateless OAuth AES-256-GCM tokens |
| `OAUTH_OWNER_CODE` | Optional | `SERVER_TOKEN` | Short PIN entered on `/oauth/authorize` when connecting ChatGPT/Claude Web |
| `GITHUB_APP_CLIENT_ID` | Optional | — | Enables multi-user GitHub browser login on `/oauth/authorize` |
| `GITHUB_APP_CLIENT_SECRET` | Optional | — | GitHub App OAuth client secret |
| `GITHUB_APP_WEBHOOK_SECRET` | Optional | — | Verifies `X-Hub-Signature-256` on `POST /oauth/github/webhooks` |
| `PUBLIC_BASE_URL` | Optional | Auto-detected | Override public origin if behind a custom reverse proxy |
| `ALLOWED_REPOS` | Optional | All repos | Comma-separated `owner/repo` allowlist |
| `PROTECTED_BRANCHES` | Optional | Empty | Comma-separated branches to block direct commits (GitHub branch protection still applies) |
| `PORT` | Node/Docker only | `3000` | HTTP listen port (unused on Cloudflare Workers) |

> **Zero-config PAT Passthrough:** Leave both `SERVER_TOKEN` and `GITHUB_TOKEN` empty and any MCP client can authenticate directly with `Authorization: Bearer <your-github-pat>`.

---

## Connect Any AI Agent

### 1. ChatGPT Web / Custom Apps (OAuth 2.1)
1. Open **ChatGPT → Settings → Connectors / Apps → Add MCP Server**.
2. Set **MCP URL** to `https://<your-host>/mcp`.
3. Select **OAuth** authentication (ChatGPT automatically discovers `/.well-known/oauth-protected-resource` and registers via `/oauth/register`).
4. Approve with `OAUTH_OWNER_CODE` (or sign in via GitHub if GitHub App vars are set).

### 2. Claude Web & Claude Desktop (OAuth 2.1)
- **Claude Web:** Go to **Settings → Integrations → Add Custom Integration**, paste `https://<your-host>/mcp`, and complete the OAuth 2.1 PKCE login.
- **Claude Desktop (`claude_desktop_config.json`):**
```json
{
  "mcpServers": {
    "purr-github": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://<your-host>/mcp", "--header", "Authorization: Bearer ${SERVER_TOKEN}"]
    }
  }
}
```

### 3. Cursor / Windsurf / VS Code / Cline (`.mcp.json`)
```json
{
  "mcpServers": {
    "purr-github": {
      "url": "https://<your-host>/mcp",
      "headers": {
        "Authorization": "Bearer <SERVER_TOKEN_OR_GITHUB_PAT>"
      }
    }
  }
}
```

### 4. OpenAI Codex CLI / Gemini CLI
```bash
# Codex CLI
codex mcp add purr-github --url https://<your-host>/mcp --bearer-token-env-var SERVER_TOKEN

# Verify any deployment with curl
curl https://<your-host>/health
```

---

## Complete 40-Tool Catalog

OAuth scopes are hierarchical: `github.read` → `github.plan` → `github.write` → `github.admin` (legacy `repo` maps to `github.admin`).

| Scope | Count | Tools |
| :--- | :-: | :--- |
| **`github.read`** | 16 | `read_operating_guide`, `get_authenticated_user`, `get_repository`, `list_issues`, `list_pull_requests`, `get_pull_request` (10 sub-methods incl. GraphQL review threads & check runs), `get_file`, `list_directory`, `get_files_batch`, `list_tree`, `compare_refs`, `list_commits`, `get_commit`, `list_branches`, `list_pull_request_files`, `search_code` |
| **`github.plan`** | 3 | `get_verification_plan`, `compare_and_verify_pr`, `verify_mcp_deploy` |
| **`github.write`** | 18 | `create_issue`, `create_branch`, `commit_small_text_files`, `create_branch_and_commit`, `commit_files`, `apply_unified_diff`, `create_branch_commit_pr`, `commit_zip_archive`, `commit_files_from_manifest_url`, `commit_large_file_from_url`, `update_file`, `create_pull_request`, `update_pull_request`, `update_pull_request_draft_state`, `request_pull_request_reviewers`, `update_pull_request_branch`, `comment_pull_request`, `create_verification_comment` |
| **`github.admin`** | 3 | `create_repository`, `delete_file`, `merge_pull_request` |

---

## Verification & Quality Gates

```bash
npm run check
```

Every PR runs syntax verification, the full `node --test` suite (40-tool parity, OAuth 2.1 PKCE + refresh rotation, HMAC webhooks, pure-JS ZIP extraction, `<10ms` CPU benchmark), and **ProdSeal** SARIF security & production-readiness scanning.

## License

MIT — © `0xheycat`
