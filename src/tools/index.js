import { decorateGithubTools } from '../mcp-app.js';
import { prAndVerifyTools } from './pr-verify.js';
import { readTools } from './read.js';
import { writeTools } from './write.js';

export const OAUTH_SCOPES = Object.freeze([
  'github.read',
  'github.plan',
  'github.write',
  'github.admin',
]);

const SCOPE_RANK = new Map(OAUTH_SCOPES.map((scope, index) => [scope, index]));
const LEGACY_SCOPE_ALIASES = new Map([
  ['read:user', 'github.read'],
  ['user:email', 'github.read'],
  ['repo', 'github.admin'],
]);

const PLAN_TOOLS = new Set(['get_verification_plan', 'compare_and_verify_pr']);
const ADMIN_TOOLS = new Set(['create_repository', 'merge_pull_request', 'delete_file']);

export const ALL_TOOLS = Object.freeze([
  ...readTools,
  ...writeTools,
  ...prAndVerifyTools,
]);

export const TOOL_MAP = new Map(ALL_TOOLS.map((tool) => [tool.name, tool]));

export function normalizeRequestedScopes(raw) {
  const requested = String(raw ?? '').split(/\s+/).filter(Boolean);
  const values = requested.length === 0 ? ['github.admin'] : requested;
  const canonical = values.map((scope) => LEGACY_SCOPE_ALIASES.get(scope) ?? scope);
  if (canonical.some((scope) => !SCOPE_RANK.has(scope))) {
    throw new Error('unsupported_scope');
  }
  return Object.freeze([...new Set(canonical)].sort((a, b) => SCOPE_RANK.get(a) - SCOPE_RANK.get(b)));
}

export function requiredScopeForTool(tool) {
  if (ADMIN_TOOLS.has(tool?.name)) return 'github.admin';
  if (PLAN_TOOLS.has(tool?.name)) return 'github.plan';
  return tool?.annotations?.readOnlyHint === true ? 'github.read' : 'github.write';
}

export function scopeAllows(grantedScopes, requiredScope) {
  const requiredRank = SCOPE_RANK.get(requiredScope);
  if (requiredRank === undefined) return false;
  return (grantedScopes ?? []).some((scope) => (SCOPE_RANK.get(scope) ?? -1) >= requiredRank);
}

export const TOOLS_BY_SCOPE = Object.freeze(
  OAUTH_SCOPES.reduce((acc, scope) => {
    acc[scope] = Object.freeze(
      ALL_TOOLS.filter((tool) => requiredScopeForTool(tool) === scope).map((tool) => tool.name),
    );
    return acc;
  }, {}),
);

const DECORATED_DEFINITIONS = decorateGithubTools(
  ALL_TOOLS.map(({ name, description, inputSchema, annotations, _meta }) => ({
    name,
    description,
    inputSchema,
    ...(annotations ? { annotations } : {}),
    ...(_meta ? { _meta } : {}),
    securitySchemes: [{ type: 'oauth2', scopes: [requiredScopeForTool({ name, annotations })] }],
  })),
);

export function toolDefinitionsForScopes(grantedScopes) {
  if (!grantedScopes) return DECORATED_DEFINITIONS;
  return DECORATED_DEFINITIONS.filter((tool) => scopeAllows(grantedScopes, requiredScopeForTool(tool)));
}
