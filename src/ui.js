function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const SCOPE_META = Object.freeze({
  'github.read': {
    title: 'Read',
    desc: 'Repositories, files, commits, and pull requests',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7Z"/><circle cx="12" cy="12" r="3"/></svg>',
  },
  'github.plan': {
    title: 'Verify',
    desc: 'Pull request checks and verification plans',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>',
  },
  'github.write': {
    title: 'Write',
    desc: 'Branches, commits, diffs, and pull requests',
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg>',
  },
  'github.admin': {
    title: 'Admin',
    desc: 'Create repositories, delete files, and merge PRs',
    warn: true,
    icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>',
  },
});

const PURR_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M5 10V5l4 3a7.5 7.5 0 0 1 6 0l4-3v5a7 7 0 0 1-14 0Z"/><circle cx="9.5" cy="11.5" r="1" fill="currentColor"/><circle cx="14.5" cy="11.5" r="1" fill="currentColor"/><path d="M10.5 14.5c.8.6 2.2.6 3 0"/></svg>';
const CLIENT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="18" height="13" rx="3"/><path d="M8 20h8"/><path d="M12 17v3"/></svg>';
const GITHUB_ICON = '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.11.79-.25.79-.56v-2c-3.2.7-3.88-1.54-3.88-1.54a3.05 3.05 0 0 0-1.28-1.69c-1.05-.72.08-.7.08-.7a2.42 2.42 0 0 1 1.76 1.19 2.45 2.45 0 0 0 3.35.96 2.45 2.45 0 0 1 .73-1.54c-2.56-.29-5.25-1.28-5.25-5.7a4.46 4.46 0 0 1 1.19-3.1 4.14 4.14 0 0 1 .11-3.06s.97-.31 3.17 1.18a10.9 10.9 0 0 1 5.77 0c2.2-1.49 3.16-1.18 3.16-1.18a4.14 4.14 0 0 1 .12 3.06 4.46 4.46 0 0 1 1.18 3.1c0 4.43-2.7 5.4-5.27 5.69a2.75 2.75 0 0 1 .78 2.13v3.16c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z"/></svg>';

function safeHost(uri) {
  try {
    const u = new URL(uri);
    return `${u.host}${u.pathname}`;
  } catch {
    return String(uri ?? '');
  }
}

function formatTtl(seconds) {
  if (seconds >= 3600) {
    const hrs = Math.round((seconds / 3600) * 10) / 10;
    return `${hrs} hr`;
  }
  return `${Math.round(seconds / 60)} min`;
}

export function renderApprovalPage({
  actionUrl,
  origin,
  params,
  requestedScopes,
  selectedScopes,
  toolsByScope,
  githubAppConfigured,
  accessTtlSeconds = 3600,
  availableRepos = [],
  selectedRepos = [],
  allowedReposValue = '',
  errorMessage = '',
  nonce,
}) {
  const activeScopes = new Set(selectedScopes && selectedScopes.length > 0 ? selectedScopes : requestedScopes);
  const allOrdered = ['github.read', 'github.plan', 'github.write', 'github.admin'];
  const maxRank = Math.max(...requestedScopes.map((s) => allOrdered.indexOf(s)));
  const offeredScopes = allOrdered.filter((_, idx) => idx <= (maxRank >= 0 ? maxRank : 3));

  const hiddenInputs = Object.entries(params)
    .filter(([key, val]) => val !== undefined && val !== '' && !['owner_code', 'approved_scopes', 'allowed_repos', 'selected_repos', 'decision'].includes(key))
    .map(([key, val]) => `<input type="hidden" name="${escapeHtml(key)}" value="${escapeHtml(val)}" />`)
    .join('\n');

  const scopeRows = offeredScopes.map((scope) => {
    const meta = SCOPE_META[scope];
    const tools = toolsByScope[scope] ?? [];
    const implied = activeScopes.has(scope)
      || (activeScopes.has('github.admin') && scope !== 'github.admin')
      || (activeScopes.has('github.write') && (scope === 'github.read' || scope === 'github.plan'))
      || (activeScopes.has('github.plan') && scope === 'github.read');
    const isChecked = selectedScopes && selectedScopes.length > 0 ? selectedScopes.includes(scope) : implied;

    return `<div class="row">
      <div class="row-top">
        <div class="row-ico${meta.warn ? ' warn' : ''}">${meta.icon}</div>
        <div class="row-text">
          <div class="row-title">${escapeHtml(meta.title)} <span class="count">${tools.length}</span></div>
          <div class="row-desc">${escapeHtml(meta.desc)}</div>
        </div>
        <label class="switch" aria-label="Allow ${escapeHtml(meta.title)}">
          <input type="checkbox" name="approved_scopes" value="${escapeHtml(scope)}" ${isChecked ? 'checked' : ''} />
          <span class="slider"></span>
        </label>
      </div>
      <details class="row-more">
        <summary>Included tools</summary>
        <div class="tools">${tools.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}</div>
      </details>
    </div>`;
  }).join('\n');

  const clientDisplay = params.client_id || 'Assistant';
  const redirectDisplay = safeHost(params.redirect_uri || '');
  const selectedRepoSet = new Set((selectedRepos ?? []).map((r) => String(r).toLowerCase()));
  const hasSelectedRepos = selectedRepoSet.size > 0 || Boolean(String(allowedReposValue ?? '').trim());
  const repoCountLabel = selectedRepoSet.size > 0
    ? `${selectedRepoSet.size} selected`
    : (availableRepos.length > 0 ? `All (${availableRepos.length} repos)` : 'All repositories');
  const repoPickerItems = availableRepos.map((repo) => {
    const fullName = typeof repo === 'string' ? repo : repo.fullName;
    const isPrivate = typeof repo === 'object' && Boolean(repo.isPrivate);
    const isChecked = selectedRepoSet.has(fullName.toLowerCase());
    return `<label class="repo-item">
              <span class="repo-meta">
                <span class="repo-name">${escapeHtml(fullName)}</span>
                <span class="repo-badge${isPrivate ? ' priv' : ''}">${isPrivate ? 'Private' : 'Public'}</span>
              </span>
              <span class="switch">
                <input type="checkbox" name="selected_repos" value="${escapeHtml(fullName)}" ${isChecked ? 'checked' : ''} />
                <span class="slider"></span>
              </span>
            </label>`;
  }).join('\n');

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Authorize · Purr</title>
  <style nonce="${nonce}">
    :root{
      color-scheme:dark;
      --bg:#0b0b0d;
      --sheet:rgba(28,28,30,.82);
      --group:rgba(255,255,255,.045);
      --line:rgba(255,255,255,.09);
      --line-soft:rgba(255,255,255,.06);
      --text:#f5f5f7;
      --sub:#98989d;
      --muted:#6e6e73;
      --blue:#0a84ff;
      --blue-hi:#409cff;
      --green:#30d158;
      --amber:#ff9f0a;
      --red:#ff453a;
    }
    *{box-sizing:border-box;-webkit-font-smoothing:antialiased}
    body{
      margin:0;min-height:100vh;
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","Helvetica Neue",system-ui,sans-serif;
      background:
        radial-gradient(900px 600px at 50% -15%,rgba(255,255,255,.06),transparent 65%),
        var(--bg);
      color:var(--text);
      display:grid;place-items:center;
      padding:28px 16px;
    }
    .sheet{
      width:100%;max-width:440px;
      background:var(--sheet);
      backdrop-filter:blur(32px) saturate(180%);
      -webkit-backdrop-filter:blur(32px) saturate(180%);
      border:1px solid var(--line);
      border-radius:20px;
      box-shadow:0 36px 90px rgba(0,0,0,.65),inset 0 1px 0 rgba(255,255,255,.08);
      overflow:hidden;
    }
    .chrome{
      height:38px;padding:0 16px;
      display:flex;align-items:center;justify-content:space-between;
      border-bottom:1px solid var(--line-soft);
      background:rgba(255,255,255,.02);
    }
    .lights{display:flex;gap:7px}
    .lights i{display:block;width:11px;height:11px;border-radius:50%}
    .lights i:nth-child(1){background:#ff5f57}
    .lights i:nth-child(2){background:#febc2e}
    .lights i:nth-child(3){background:#28c840}
    .chrome-title{font-size:12px;font-weight:500;color:var(--sub);letter-spacing:-.01em}
    .chrome-pad{width:47px}
    .body{padding:26px 24px 22px}
    .apps{display:flex;align-items:center;justify-content:center;gap:14px;margin-bottom:18px}
    .squircle{
      width:48px;height:48px;border-radius:13px;
      background:linear-gradient(180deg,#2c2c2e,#1c1c1e);
      border:1px solid rgba(255,255,255,.12);
      display:grid;place-items:center;color:var(--text);
      box-shadow:0 8px 20px rgba(0,0,0,.35);
    }
    .squircle.primary{background:linear-gradient(180deg,#f5f5f7,#d1d1d6);color:#0b0b0d;border-color:rgba(255,255,255,.5)}
    .squircle svg{width:23px;height:23px}
    .arrow{color:var(--muted);font-size:14px;letter-spacing:2px}
    .head{text-align:center;margin-bottom:22px}
    h1{margin:0 0 6px;font-size:20px;font-weight:600;letter-spacing:-.025em}
    .head p{margin:0;font-size:13.5px;color:var(--sub);line-height:1.45}
    .head strong{color:var(--text);font-weight:500}
    .label{
      font-size:11.5px;font-weight:500;color:var(--sub);
      letter-spacing:.02em;margin:0 0 8px 4px;
    }
    .group{
      background:var(--group);
      border:1px solid var(--line-soft);
      border-radius:14px;
      overflow:hidden;
      margin-bottom:16px;
    }
    .row{padding:11px 14px;border-bottom:1px solid var(--line-soft)}
    .row:last-child{border-bottom:0}
    .row-top{display:flex;align-items:center;gap:12px}
    .row-ico{
      width:30px;height:30px;border-radius:8px;flex-shrink:0;
      background:rgba(255,255,255,.06);color:var(--text);
      display:grid;place-items:center;
    }
    .row-ico.warn{color:var(--amber);background:rgba(255,159,10,.12)}
    .row-ico svg{width:15px;height:15px}
    .row-text{flex:1;min-width:0}
    .row-title{font-size:13.5px;font-weight:500;color:var(--text);display:flex;align-items:center;gap:6px}
    .count{font-size:11px;color:var(--muted);font-weight:400}
    .row-desc{font-size:12px;color:var(--sub);margin-top:1px;line-height:1.35}
    .switch{position:relative;display:inline-block;width:38px;height:22px;flex-shrink:0;cursor:pointer}
    .switch input{opacity:0;width:0;height:0;position:absolute}
    .slider{
      position:absolute;inset:0;border-radius:999px;
      background:#39393d;transition:background .18s ease;
    }
    .slider:before{
      content:"";position:absolute;width:18px;height:18px;left:2px;top:2px;
      border-radius:50%;background:#fff;
      box-shadow:0 1px 3px rgba(0,0,0,.35);
      transition:transform .18s ease;
    }
    .switch input:checked + .slider{background:var(--green)}
    .switch input:checked + .slider:before{transform:translateX(16px)}
    .row-more{margin:6px 0 0 42px}
    .row-more summary{font-size:11.5px;color:var(--muted);cursor:pointer;user-select:none}
    .row-more summary:hover{color:var(--sub)}
    .tools{display:flex;flex-wrap:wrap;gap:4px;margin-top:6px}
    .tools span{
      font-size:10.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
      color:var(--sub);background:rgba(255,255,255,.04);
      border:1px solid var(--line-soft);padding:2px 6px;border-radius:6px;
    }
    .field-row{padding:10px 14px;border-bottom:1px solid var(--line-soft)}
    .field-row:last-child{border-bottom:0}
    .field-row label{display:flex;justify-content:space-between;font-size:12px;color:var(--sub);margin-bottom:5px}
    .field-row label span{color:var(--muted);font-size:11px}
    .field-row input{
      width:100%;border:0;outline:0;background:transparent;
      color:var(--text);font-size:14px;padding:2px 0;font-family:inherit;
    }
    .field-row input::placeholder{color:var(--muted)}
    .repo-picker{border-bottom:1px solid var(--line-soft)}
    .repo-picker:last-child{border-bottom:0}
    .repo-summary{
      list-style:none;cursor:pointer;user-select:none;
      padding:11px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;
    }
    .repo-summary::-webkit-details-marker{display:none}
    .repo-summary-main{min-width:0;flex:1}
    .repo-summary-title{font-size:13.5px;font-weight:500;color:var(--text);display:flex;align-items:center;gap:6px}
    .repo-summary-sub{font-size:11.5px;color:var(--sub);margin-top:2px}
    .repo-summary-right{display:flex;align-items:center;gap:8px;flex-shrink:0}
    .repo-pill{
      font-size:11px;color:var(--sub);background:rgba(255,255,255,.06);
      border:1px solid var(--line-soft);padding:3px 8px;border-radius:999px;
    }
    .repo-chev{color:var(--muted);font-size:12px;transition:transform .16s ease}
    .repo-picker[open] .repo-chev{transform:rotate(180deg)}
    .repo-dropdown{border-top:1px solid var(--line-soft);background:rgba(0,0,0,.16)}
    .repo-list{max-height:210px;overflow-y:auto;-webkit-overflow-scrolling:touch}
    .repo-item{
      display:flex;align-items:center;justify-content:space-between;gap:10px;
      padding:9px 14px;border-bottom:1px solid var(--line-soft);cursor:pointer;
    }
    .repo-item:last-child{border-bottom:0}
    .repo-item:hover{background:rgba(255,255,255,.03)}
    .repo-meta{min-width:0;flex:1;display:flex;align-items:center;gap:6px}
    .repo-name{
      font-size:12.5px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
      color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;
    }
    .repo-badge{
      font-size:10px;color:var(--muted);background:rgba(255,255,255,.05);
      border:1px solid var(--line-soft);padding:1px 6px;border-radius:999px;flex-shrink:0;
    }
    .repo-badge.priv{color:var(--amber);border-color:rgba(255,159,10,.28);background:rgba(255,159,10,.1)}
    .repo-custom{padding:10px 14px;border-top:1px solid var(--line-soft)}
    .repo-custom label{display:flex;justify-content:space-between;font-size:11.5px;color:var(--muted);margin-bottom:4px}
    .repo-custom input{
      width:100%;border:0;outline:0;background:transparent;
      color:var(--text);font-size:13.5px;padding:2px 0;font-family:inherit;
    }
    .repo-custom input::placeholder{color:var(--muted)}
    .meta-details{margin-bottom:16px}
    .meta-details summary{
      font-size:12px;color:var(--sub);cursor:pointer;padding:2px 4px;user-select:none;
    }
    .meta-grid{
      margin-top:8px;padding:10px 14px;border-radius:12px;
      background:var(--group);border:1px solid var(--line-soft);
      display:grid;grid-template-columns:88px 1fr;gap:6px 10px;font-size:12px;
    }
    .meta-grid dt{color:var(--muted)}
    .meta-grid dd{margin:0;color:var(--sub);word-break:break-all;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:11.5px}
    .alert{
      background:rgba(255,69,58,.14);border:1px solid rgba(255,69,58,.32);
      color:#ff948e;font-size:12.5px;padding:10px 12px;border-radius:11px;margin-bottom:14px;
    }
    .actions{display:grid;grid-template-columns:1fr 1.55fr;gap:10px}
    button{
      height:40px;border-radius:11px;border:0;font-family:inherit;
      font-size:13.5px;font-weight:500;cursor:pointer;
      display:inline-flex;align-items:center;justify-content:center;gap:8px;
      transition:background .15s,opacity .15s,transform .08s;
    }
    button:active{transform:scale(.985)}
    .btn-cancel{background:rgba(255,255,255,.08);color:var(--text)}
    .btn-cancel:hover{background:rgba(255,255,255,.13)}
    .btn-primary{background:var(--blue);color:#fff}
    .btn-primary:hover{background:var(--blue-hi)}
    .btn-primary svg{width:16px;height:16px}
    .foot{
      padding:12px 24px;border-top:1px solid var(--line-soft);
      text-align:center;font-size:11.5px;color:var(--muted);
    }
    @media (max-width:440px){.actions{grid-template-columns:1fr}.body{padding:20px 16px}}
  </style>
</head>
<body>
  <main class="sheet">
    <header class="chrome">
      <div class="lights" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="chrome-title">Authorization</div>
      <div class="chrome-pad"></div>
    </header>

    <form class="body" method="POST" action="${escapeHtml(actionUrl)}">
      <div class="apps">
        <div class="squircle primary" aria-hidden="true">${PURR_ICON}</div>
        <div class="arrow" aria-hidden="true">•••</div>
        <div class="squircle" aria-hidden="true">${CLIENT_ICON}</div>
      </div>

      <div class="head">
        <h1>Sign in to Purr</h1>
        <p><strong>${escapeHtml(clientDisplay)}</strong> is requesting access to your GitHub account.</p>
      </div>

      ${errorMessage ? `<div class="alert" role="alert">${escapeHtml(errorMessage)}</div>` : ''}
      ${hiddenInputs}

      <p class="label">Permissions</p>
      <div class="group">${scopeRows}</div>

      <div class="group">
        <details class="repo-picker"${hasSelectedRepos ? ' open' : ''}>
          <summary class="repo-summary">
            <div class="repo-summary-main">
              <div class="repo-summary-title">Repositories <span class="count">Optional</span></div>
              <div class="repo-summary-sub">Leave off for all repos, or toggle specific repositories</div>
            </div>
            <div class="repo-summary-right">
              <span class="repo-pill">${escapeHtml(repoCountLabel)}</span>
              <span class="repo-chev" aria-hidden="true">▾</span>
            </div>
          </summary>
          <div class="repo-dropdown">
            ${repoPickerItems ? `<div class="repo-list">${repoPickerItems}</div>` : ''}
            <div class="repo-custom">
              <label for="allowed_repos">Custom repositories <span>Comma-separated</span></label>
              <input id="allowed_repos" name="allowed_repos" type="text" placeholder="All repositories (or owner/repo)" value="${escapeHtml(allowedReposValue)}" />
            </div>
          </div>
        </details>
        ${githubAppConfigured ? '' : `
        <div class="field-row">
          <label for="owner_code">Passcode <span>Keychain autofill</span></label>
          <input id="owner_code" name="owner_code" type="password" autocomplete="current-password" placeholder="Enter your passcode" />
        </div>`}
      </div>

      <details class="meta-details">
        <summary>Connection details</summary>
        <dl class="meta-grid">
          <dt>Client</dt><dd>${escapeHtml(clientDisplay)}</dd>
          <dt>Callback</dt><dd>${escapeHtml(redirectDisplay)}</dd>
          <dt>Endpoint</dt><dd>${escapeHtml(origin)}/mcp</dd>
          <dt>Session</dt><dd>${escapeHtml(formatTtl(accessTtlSeconds))}</dd>
        </dl>
      </details>

      <div class="actions">
        <button class="btn-cancel" type="submit" name="decision" value="deny" formnovalidate>Cancel</button>
        <button class="btn-primary" type="submit" name="decision" value="approve">
          ${githubAppConfigured ? `${GITHUB_ICON}<span>Continue with GitHub</span>` : '<span>Continue</span>'}
        </button>
      </div>
    </form>

    <footer class="foot">Purr GitHub MCP · ${escapeHtml(safeHost(origin))}</footer>
  </main>
</body>
</html>`;
}

export function renderRootDashboard({
  origin,
  version,
  config,
  toolsByScope,
  totalTools,
  nonce,
}) {
  const mcpUrl = `${origin}/mcp`;
  const callbackUrl = `${origin}/oauth/github/callback`;
  const authMode = config.githubAppConfigured
    ? 'GitHub App'
    : config.serverToken && config.githubToken
      ? 'Owner Passcode'
      : 'Direct PAT';

  const statusRows = [
    { name: 'GitHub Token', active: Boolean(config.githubToken) },
    { name: 'Server Key', active: Boolean(config.serverToken) },
    { name: 'GitHub App', active: config.githubAppConfigured },
    { name: 'Webhooks', active: Boolean(config.githubAppWebhookSecret) },
  ];

  const capabilityRows = ['github.read', 'github.plan', 'github.write', 'github.admin'].map((scope) => {
    const meta = SCOPE_META[scope];
    const tools = toolsByScope[scope] ?? [];
    return `<details class="cap-row">
      <summary>
        <span class="cap-ico${meta.warn ? ' warn' : ''}">${meta.icon}</span>
        <span class="cap-copy">
          <strong>${escapeHtml(meta.title)}</strong>
          <span>${escapeHtml(meta.desc)}</span>
        </span>
        <span class="cap-count">${tools.length}</span>
      </summary>
      <div class="tools">${tools.map((t) => `<span>${escapeHtml(t)}</span>`).join('')}</div>
    </details>`;
  }).join('\n');

  const clientConfig = JSON.stringify({
    mcpServers: {
      'purr-github': {
        url: mcpUrl,
        headers: { Authorization: 'Bearer <TOKEN>' },
      },
    },
  }, null, 2);

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Purr · GitHub MCP</title>
  <style nonce="${nonce}">
    :root{
      color-scheme:dark;
      --bg:#0b0b0d;
      --window:rgba(28,28,30,.82);
      --group:rgba(255,255,255,.045);
      --line:rgba(255,255,255,.095);
      --line-soft:rgba(255,255,255,.06);
      --text:#f5f5f7;
      --sub:#98989d;
      --muted:#6e6e73;
      --blue:#0a84ff;
      --green:#30d158;
      --amber:#ff9f0a;
    }
    *{box-sizing:border-box;-webkit-font-smoothing:antialiased}
    body{
      margin:0;min-height:100vh;
      font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","SF Pro Text","Helvetica Neue",system-ui,sans-serif;
      background:
        radial-gradient(1000px 620px at 50% -18%,rgba(255,255,255,.065),transparent 65%),
        var(--bg);
      color:var(--text);
      display:flex;justify-content:center;align-items:flex-start;
      padding:36px 16px;
    }
    .window{
      width:100%;max-width:820px;
      background:var(--window);
      backdrop-filter:blur(32px) saturate(180%);
      -webkit-backdrop-filter:blur(32px) saturate(180%);
      border:1px solid var(--line);
      border-radius:20px;
      box-shadow:0 40px 100px rgba(0,0,0,.68),inset 0 1px 0 rgba(255,255,255,.09);
      overflow:hidden;
    }
    .titlebar{
      height:44px;padding:0 18px;
      display:flex;align-items:center;justify-content:space-between;
      border-bottom:1px solid var(--line-soft);
      background:rgba(255,255,255,.02);
    }
    .lights{display:flex;gap:8px;align-items:center}
    .lights i{display:block;width:12px;height:12px;border-radius:50%}
    .lights i:nth-child(1){background:#ff5f57}
    .lights i:nth-child(2){background:#febc2e}
    .lights i:nth-child(3){background:#28c840}
    .win-title{font-size:13px;font-weight:500;color:var(--sub);letter-spacing:-.01em}
    .live{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--sub)}
    .live i{width:7px;height:7px;border-radius:50%;background:var(--green);box-shadow:0 0 8px rgba(48,209,88,.6)}
    .content{padding:28px 26px 24px;display:flex;flex-direction:column;gap:22px}
    .hero{display:flex;align-items:center;justify-content:space-between;gap:16px;flex-wrap:wrap}
    .brand{display:flex;align-items:center;gap:14px}
    .squircle{
      width:48px;height:48px;border-radius:13px;
      background:linear-gradient(180deg,#f5f5f7,#d1d1d6);color:#0b0b0d;
      display:grid;place-items:center;box-shadow:0 8px 20px rgba(0,0,0,.35);
    }
    .squircle svg{width:24px;height:24px}
    h1{margin:0;font-size:21px;font-weight:600;letter-spacing:-.025em}
    .subtitle{margin:3px 0 0;font-size:13.5px;color:var(--sub)}
    .summary-pills{display:flex;gap:8px;flex-wrap:wrap}
    .pill{
      font-size:12px;color:var(--sub);
      background:var(--group);border:1px solid var(--line-soft);
      padding:5px 11px;border-radius:999px;
    }
    .pill strong{color:var(--text);font-weight:500}
    .flow{
      display:grid;grid-template-columns:repeat(4,1fr);
      background:var(--group);border:1px solid var(--line-soft);
      border-radius:14px;overflow:hidden;
    }
    .step{padding:14px 16px;border-right:1px solid var(--line-soft)}
    .step:last-child{border-right:0}
    .step-title{font-size:13px;font-weight:500;color:var(--text)}
    .step-sub{font-size:11.5px;color:var(--sub);margin-top:3px;line-height:1.35}
    .grid2{display:grid;grid-template-columns:1.25fr .75fr;gap:16px}
    .section-title{font-size:11.5px;font-weight:500;color:var(--sub);margin:0 0 8px 4px;letter-spacing:.02em}
    .group{
      background:var(--group);border:1px solid var(--line-soft);
      border-radius:14px;overflow:hidden;
    }
    .item{padding:11px 14px;border-bottom:1px solid var(--line-soft)}
    .item:last-child{border-bottom:0}
    .item-k{font-size:11.5px;color:var(--muted);margin-bottom:3px}
    .item-v{
      font-size:12.5px;color:var(--text);
      font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
      word-break:break-all;user-select:all;
    }
    .snippet summary{
      font-size:12.5px;color:var(--blue);cursor:pointer;user-select:none;
    }
    .snippet pre{
      margin:10px 0 0;padding:12px;border-radius:10px;
      background:rgba(0,0,0,.35);border:1px solid var(--line-soft);
      font-size:11.5px;color:var(--sub);overflow-x:auto;
      font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
    }
    .st-row{
      display:flex;align-items:center;justify-content:space-between;
      padding:11px 14px;border-bottom:1px solid var(--line-soft);font-size:13px;
    }
    .st-row:last-child{border-bottom:0}
    .st-val{display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--sub)}
    .st-dot{width:7px;height:7px;border-radius:50%;background:#48484a}
    .st-dot.on{background:var(--green)}
    .cap-row{border-bottom:1px solid var(--line-soft);padding:11px 14px}
    .cap-row:last-child{border-bottom:0}
    .cap-row summary{display:flex;align-items:center;gap:12px;cursor:pointer;list-style:none}
    .cap-row summary::-webkit-details-marker{display:none}
    .cap-ico{
      width:30px;height:30px;border-radius:8px;flex-shrink:0;
      background:rgba(255,255,255,.06);color:var(--text);
      display:grid;place-items:center;
    }
    .cap-ico.warn{color:var(--amber);background:rgba(255,159,10,.12)}
    .cap-ico svg{width:15px;height:15px}
    .cap-copy{flex:1;min-width:0}
    .cap-copy strong{display:block;font-size:13.5px;font-weight:500}
    .cap-copy span{display:block;font-size:12px;color:var(--sub)}
    .cap-count{font-size:12.5px;color:var(--muted);font-variant-numeric:tabular-nums}
    .tools{display:flex;flex-wrap:wrap;gap:5px;margin:10px 0 2px 42px}
    .tools span{
      font-size:11px;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;
      color:var(--sub);background:rgba(255,255,255,.04);
      border:1px solid var(--line-soft);padding:2px 7px;border-radius:6px;
    }
    .foot{
      padding:13px 22px;border-top:1px solid var(--line-soft);
      display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;
      font-size:12px;color:var(--muted);
    }
    .foot nav{display:flex;gap:14px}
    .foot a{color:var(--sub);text-decoration:none}
    .foot a:hover{color:var(--text)}
    @media (max-width:700px){
      .flow,.grid2{grid-template-columns:1fr}
      .step{border-right:0;border-bottom:1px solid var(--line-soft)}
      .step:last-child{border-bottom:0}
    }
  </style>
</head>
<body>
  <main class="window">
    <header class="titlebar">
      <div class="lights" aria-hidden="true"><i></i><i></i><i></i></div>
      <div class="win-title">Purr</div>
      <div class="live"><i></i>Online</div>
    </header>

    <div class="content">
      <section class="hero">
        <div class="brand">
          <div class="squircle" aria-hidden="true">${PURR_ICON}</div>
          <div>
            <h1>Purr GitHub MCP</h1>
            <p class="subtitle">Private GitHub bridge for your AI assistants.</p>
          </div>
        </div>
        <div class="summary-pills">
          <span class="pill">Mode <strong>${escapeHtml(authMode)}</strong></span>
          <span class="pill"><strong>${totalTools}</strong> Tools</span>
        </div>
      </section>

      <section class="flow" aria-label="Flow">
        <div class="step"><div class="step-title">Assistant</div><div class="step-sub">ChatGPT, Claude, Cursor, CLI</div></div>
        <div class="step"><div class="step-title">Authorization</div><div class="step-sub">OAuth 2.1 with per-scope consent</div></div>
        <div class="step"><div class="step-title">Purr Gateway</div><div class="step-sub">Stateless edge request routing</div></div>
        <div class="step"><div class="step-title">GitHub</div><div class="step-sub">Repositories, commits, and PRs</div></div>
      </section>

      <section class="grid2">
        <div>
          <p class="section-title">Connect</p>
          <div class="group">
            <div class="item">
              <div class="item-k">Server URL</div>
              <div class="item-v">${escapeHtml(mcpUrl)}</div>
            </div>
            <div class="item">
              <div class="item-k">GitHub OAuth Callback</div>
              <div class="item-v">${escapeHtml(callbackUrl)}</div>
            </div>
            <div class="item">
              <details class="snippet">
                <summary>Client configuration (.mcp.json)</summary>
                <pre>${escapeHtml(clientConfig)}</pre>
              </details>
            </div>
          </div>
        </div>

        <div>
          <p class="section-title">Configuration</p>
          <div class="group">
            ${statusRows.map((row) => `<div class="st-row">
              <span>${escapeHtml(row.name)}</span>
              <span class="st-val"><i class="st-dot${row.active ? ' on' : ''}"></i>${row.active ? 'Active' : 'Not set'}</span>
            </div>`).join('')}
          </div>
        </div>
      </section>

      <section>
        <p class="section-title">Capabilities</p>
        <div class="group">${capabilityRows}</div>
      </section>
    </div>

    <footer class="foot">
      <span>Purr v${escapeHtml(version)}</span>
      <nav>
        <a href="/.well-known/oauth-protected-resource">OAuth Metadata</a>
        <a href="/health">Health</a>
        <a href="https://github.com/0xheycat/Purr-github-MCP">GitHub</a>
      </nav>
    </footer>
  </main>
</body>
</html>`;
}
