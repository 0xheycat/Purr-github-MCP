<p align="center">
  <img src="assets/logo.jpg" alt="Purr GitHub MCP" width="100%" />
</p>

<h1 align="center">Purr GitHub MCP</h1>

<p align="center">
  <strong>Zero-dependency, edge-native GitHub MCP server with stateless OAuth 2.1 + PKCE and all 40 GitHub tools.</strong><br/>
  Runs under <strong>10ms CPU</strong> on Cloudflare Workers Free Tier and deploys anywhere — built for every AI agent.
</p>

<p align="center">
  <a href="#quick-start">Quick Start</a> ·
  <a href="#one-click-deploy">Deploy</a> ·
  <a href="#connect-your-ai-agent">Connect Agent</a> ·
  <a href="#authentication">Authentication</a> ·
  <a href="#40-github-tools">40 Tools</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#security">Security</a>
</p>

<p align="center">
  <img alt="Dependencies" src="https://img.shields.io/badge/dependencies-0-10B981?style=flat-square" />
  <img alt="GitHub Tools" src="https://img.shields.io/badge/GitHub%20tools-40-7C3AED?style=flat-square" />
  <img alt="Cloudflare Workers" src="https://img.shields.io/badge/Cloudflare%20Workers-%3C10ms%20CPU-F38020?style=flat-square&logo=cloudflare&logoColor=white" />
  <img alt="Auth" src="https://img.shields.io/badge/auth-OAuth%202.1%20%2B%20PKCE%20%2B%20PAT-111827?style=flat-square" />
  <img alt="Runtime" src="https://img.shields.io/badge/runtime-Edge%20%7C%20Node%2020%2B-3C873A?style=flat-square&logo=node.js&logoColor=white" />
  <img alt="ProdSeal" src="https://img.shields.io/badge/ProdSeal-100%2F100%20SHIP%20READY-059669?style=flat-square" />
  <img alt="License" src="https://img.shields.io/badge/license-MIT-09090B?style=flat-square" />
</p>

---

## Key Capabilities

- **Zero Dependencies, Pure Web Standards**: Built exclusively on native `fetch`, `crypto.subtle`, and `DecompressionStream`. No `node_modules`, no child processes, no database, and no persistent disk volume.
- **Edge-Native (`<10ms` CPU)**: Runs effortlessly within Cloudflare Workers Free Tier (100k req/day) with zero cold start, and shares the exact same core across Node.js, Docker, Render, Railway, Koyeb, and Fly.io.
- **Universal OAuth 2.1 + PKCE S256**: Stateless AES-256-GCM sealed tokens with full RFC 9728 Protected Resource Metadata, RFC 8414 Authorization Server Metadata, RFC 7591 Dynamic Client Registration (`/oauth/register`), optional GitHub App login, and direct PAT passthrough.
- **Complete 40-Tool GitHub Surface**: Full coverage across repositories, branches, atomic multi-file commits, unified diffs, pure-JS ZIP extraction, GraphQL PR review threads, check runs, and deployment verification.
- **Minimal Configuration**: Auto-detects `PUBLIC_BASE_URL` and OAuth endpoints from incoming requests and derives encryption keys automatically. Set just `GITHUB_TOKEN` + `SERVER_TOKEN` — or leave both blank for zero-config PAT passthrough.
- **Practical Security, Zero Overguarding**: Protects credentials, blocks `.env`/private keys and path traversal, and validates HMAC webhooks without interfering with normal workflows, lockfiles, custom branches, or repo creation.

---

## Quick Start

Deploy to **Cloudflare Workers Free Tier** in under 60 seconds:

```sh
git clone https://github.com/0xheycat/Purr-github-MCP.git
cd Purr-github-MCP
npx wrangler secret put GITHUB_TOKEN
npx wrangler secret put SERVER_TOKEN
npx wrangler deploy
```

Your MCP endpoint is live at `https://purr-github-mcp.<your-subdomain>.workers.dev/mcp` (health check at `/health`).

### One-Click Deploy

<p>
  <a href="https://deploy.workers.cloudflare.com/?url=https://github.com/0xheycat/Purr-github-MCP"><img alt="Deploy to Cloudflare Workers" src="https://deploy.workers.cloudflare.com/button" height="32" /></a>&nbsp;
  <a href="https://render.com/deploy?repo=https://github.com/0xheycat/Purr-github-MCP"><img alt="Deploy to Render" src="https://render.com/images/deploy-to-render-button.svg" height="32" /></a>&nbsp;
  <a href="https://railway.com/template?repo=https://github.com/0xheycat/Purr-github-MCP"><img alt="Deploy on Railway" src="https://railway.com/button.svg" height="32" /></a>&nbsp;
  <a href="https://app.koyeb.com/deploy?type=git&repository=github.com/0xheycat/Purr-github-MCP&branch=main&name=purr-github-mcp"><img alt="Deploy to Koyeb" src="https://www.koyeb.com/static/images/deploy/button.svg" height="32" /></a>
</p>

<details>
<summary><strong>Other runtimes: Fly.io, Docker &amp; Local Node.js</strong></summary>

```sh
# Fly.io (256MB micro, auto-stop idle via fly.toml)
fly launch --no-deploy && fly deploy

# Docker (hardened non-root USER node + HEALTHCHECK)
docker build -t purr-github-mcp .
docker run -p 3000:3000 --env-file .env purr-github-mcp

# Local Node.js 20+ (no npm install required)
npm start
```

</details>

---

## Connect Your AI Agent

Select your client below to expand its exact setup configuration:

<details>
<summary><img alt="ChatGPT Web" src="https://img.shields.io/badge/ChatGPT%20Web-OAuth%202.1%20%2B%20PKCE-10A37F?style=flat-square&logo=openai&logoColor=white" /> <strong>ChatGPT Web / Custom Apps</strong></summary>

1. Open **ChatGPT → Settings → Connectors / Apps → Add MCP Server**.
2. Set **MCP URL** to `https://<your-host>/mcp`.
3. Select **OAuth** — ChatGPT auto-discovers `/.well-known/oauth-protected-resource` and registers via `/oauth/register`.
4. Approve with `OAUTH_OWNER_CODE` (defaults to `SERVER_TOKEN`) or sign in via GitHub when GitHub App credentials are configured.

</details>

<details>
<summary><img alt="Claude Web & Desktop" src="https://img.shields.io/badge/Claude-Web%20%26%20Desktop-D97757?style=flat-square&logo=anthropic&logoColor=white" /> <strong>Claude Web &amp; Claude Desktop</strong></summary>

- **Claude Web:** Go to **Settings → Integrations → Add Custom Integration**, enter `https://<your-host>/mcp`, and complete the OAuth 2.1 PKCE login.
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

</details>

<details>
<summary><img alt="Cursor" src="https://img.shields.io/badge/Cursor-MCP-000000?style=flat-square&logo=cursor&logoColor=white" /> <img alt="Windsurf" src="https://img.shields.io/badge/Windsurf-MCP-0EA5E9?style=flat-square" /> <img alt="VS Code" src="https://img.shields.io/badge/VS%20Code%20%2F%20Cline-MCP-007ACC?style=flat-square&logo=visualstudiocode&logoColor=white" /> <strong>Cursor / Windsurf / VS Code / Cline (<code>.mcp.json</code>)</strong></summary>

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

</details>

<details>
<summary><img alt="OpenAI Codex CLI" src="https://img.shields.io/badge/Codex%20CLI-Streamable%20HTTP-111827?style=flat-square&logo=openai&logoColor=white" /> <strong>OpenAI Codex CLI</strong></summary>

```sh
codex mcp add purr-github --url https://<your-host>/mcp --bearer-token-env-var SERVER_TOKEN
```

</details>

<details>
<summary><img alt="Gemini CLI" src="https://img.shields.io/badge/Gemini%20CLI-Streamable%20HTTP-4285F4?style=flat-square&logo=googlegemini&logoColor=white" /> <strong>Gemini CLI (<code>~/.gemini/settings.json</code>)</strong></summary>

```json
{
  "mcpServers": {
    "purr-github": {
      "httpUrl": "https://<your-host>/mcp",
      "headers": {
        "Authorization": "Bearer ${SERVER_TOKEN}"
      }
    }
  }
}
```

</details>

<details>
<summary><img alt="Notion & Any MCP" src="https://img.shields.io/badge/Notion%20%26%20Any%20MCP-RFC%209728%20%2F%20PAT-374151?style=flat-square&logo=notion&logoColor=white" /> <strong>Notion &amp; Any Standard MCP Client</strong></summary>

- **MCP Endpoint:** `https://<your-host>/mcp` (Streamable HTTP JSON-RPC 2.0)
- **OAuth Discovery:** `GET /.well-known/oauth-protected-resource` &amp; `GET /.well-known/oauth-authorization-server`
- **Health Check:** `curl https://<your-host>/health`

</details>

---

## Authentication

Choose the authentication mode that matches your workflow — no database or external session store needed:

| Mode | Required Env Vars | Best For |
| :--- | :--- | :--- |
| **Owner OAuth 2.1 + Bearer** *(default)* | `GITHUB_TOKEN`, `SERVER_TOKEN` | Personal multi-agent setup across ChatGPT Web, Claude, Cursor, and CLIs |
| **Multi-User GitHub App OAuth** | `GITHUB_APP_CLIENT_ID`, `GITHUB_APP_CLIENT_SECRET` | Teams or shared deployments with per-user GitHub browser login &amp; refresh rotation |
| **Zero-Config PAT Passthrough** | *(none)* | Ephemeral / bring-your-own-token clients sending `Authorization: Bearer ghp_...` |

<details>
<summary><strong>Full Environment Reference (Optional Overrides)</strong></summary>

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `GITHUB_TOKEN` | — | Owner GitHub PAT for `SERVER_TOKEN` and Owner OAuth sessions |
| `SERVER_TOKEN` | — | Private Bearer token and master secret for stateless AES-256-GCM OAuth tokens |
| `OAUTH_OWNER_CODE` | `SERVER_TOKEN` | Short PIN entered on `/oauth/authorize` in web clients |
| `GITHUB_APP_CLIENT_ID` | — | Enables multi-user GitHub OAuth redirect flow |
| `GITHUB_APP_CLIENT_SECRET` | — | GitHub App OAuth client secret |
| `GITHUB_APP_WEBHOOK_SECRET` | — | Verifies `X-Hub-Signature-256` on `POST /oauth/github/webhooks` |
| `PUBLIC_BASE_URL` | Auto-detected | Override public origin behind a custom reverse proxy |
| `ALLOWED_REPOS` | All repos | Comma-separated `owner/repo` allowlist |
| `PROTECTED_BRANCHES` | Empty | Comma-separated branches to block direct commits |
| `PORT` | `3000` | Node/Docker HTTP listen port (unused on Cloudflare Workers) |

</details>

---

## 40 GitHub Tools

Hierarchical OAuth scopes: `github.read` → `github.plan` → `github.write` → `github.admin` (legacy `repo` maps to `github.admin`).

<details>
<summary><strong><code>github.read</code> — 16 Read &amp; Inspection Tools</strong></summary>

`read_operating_guide`, `get_authenticated_user`, `get_repository`, `list_issues`, `list_pull_requests`, `get_pull_request` *(10 sub-methods incl. GraphQL review threads, reviews, commits, &amp; check runs)*, `get_file`, `list_directory`, `get_files_batch`, `list_tree`, `compare_refs`, `list_commits`, `get_commit`, `list_branches`, `list_pull_request_files`, `search_code`

</details>

<details>
<summary><strong><code>github.plan</code> — 3 Verification &amp; Audit Tools</strong></summary>

`get_verification_plan`, `compare_and_verify_pr`, `verify_mcp_deploy`

</details>

<details>
<summary><strong><code>github.write</code> — 18 Branch, Commit, Diff, ZIP &amp; PR Tools</strong></summary>

`create_issue`, `create_branch`, `commit_small_text_files`, `create_branch_and_commit`, `commit_files`, `apply_unified_diff`, `create_branch_commit_pr`, `commit_zip_archive`, `commit_files_from_manifest_url`, `commit_large_file_from_url`, `update_file`, `create_pull_request`, `update_pull_request`, `update_pull_request_draft_state`, `request_pull_request_reviewers`, `update_pull_request_branch`, `comment_pull_request`, `create_verification_comment`

</details>

<details>
<summary><strong><code>github.admin</code> — 3 Administrative Tools</strong></summary>

`create_repository`, `delete_file`, `merge_pull_request`

</details>

---

## Architecture

```mermaid
flowchart LR
  Clients["AI Agents (Web · Desktop · IDE · CLI)"] --> Core["Web-Standard Fetch Core (src/app.js)"]
  Core --> Auth["Stateless OAuth 2.1 + PKCE<br/>DCR · AES-256-GCM · Bearer · PAT"]
  Core --> Edge["Cloudflare Workers (src/worker.js)<br/><10ms CPU · Zero Cold Start"]
  Core --> Node["Node.js / Docker (src/index.js)<br/>Single Process · Zero Disk"]
  Core --> Tools["40 GitHub Tools<br/>Read (16) · Plan (3) · Write (18) · Admin (3)"]
  Tools --> GH["GitHub REST & GraphQL API"]
```

- `src/app.js` — Runtime-agnostic Web Fetch MCP JSON-RPC router (`initialize`, `tools/list`, `tools/call`, `/health`).
- `src/oauth.js` &amp; `src/crypto.js` — Stateless OAuth 2.1 + PKCE S256, RFC 7591 DCR, HKDF + AES-256-GCM token sealing, constant-time comparisons, and GitHub HMAC-SHA256 webhook verification.
- `src/worker.js` &amp; `src/index.js` — Thin entrypoints for Cloudflare Workers and Node.js HTTP.
- `src/tools/*` — Modular GitHub tool suites (`read.js`, `write.js`, `pr-verify.js`, `zip.js`).

---

## Security

- **Protected by default:** OAuth 2.1 PKCE S256, `WWW-Authenticate` discovery, constant-time secret comparison, path traversal and `.env`/private-key blocks, live secret leak detection, SSRF guard on remote URLs, CSP nonce on the approval form, and non-root Docker execution.
- **No friction on real work:** Lockfiles, custom branch names, repo creation, batch commits, and PR merges run smoothly without arbitrary blocks.

### Local Verification

```sh
npm run check
```

Runs syntax checks, the full `node --test` suite (40-tool parity, OAuth 2.1 PKCE + refresh rotation, HMAC webhooks, pure-JS ZIP extraction, and `<10ms` CF Workers CPU benchmark), and **ProdSeal** production-readiness auditing (`100/100 SHIP READY`).

---

## License

MIT — © [`0xheycat`](https://github.com/0xheycat)
