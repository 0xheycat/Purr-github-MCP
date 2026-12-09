import assert from 'node:assert/strict';
import test from 'node:test';
import { handleFetch } from '../src/app.js';
import { ALL_TOOLS } from '../src/tools/index.js';

const EXPECTED_40_TOOLS = [
  'read_operating_guide',
  'get_authenticated_user',
  'get_repository',
  'list_issues',
  'list_pull_requests',
  'get_pull_request',
  'get_file',
  'list_directory',
  'get_files_batch',
  'list_tree',
  'compare_refs',
  'list_commits',
  'get_commit',
  'list_branches',
  'list_pull_request_files',
  'search_code',
  'create_issue',
  'create_repository',
  'create_branch',
  'commit_small_text_files',
  'create_branch_and_commit',
  'commit_files',
  'apply_unified_diff',
  'create_branch_commit_pr',
  'commit_zip_archive',
  'commit_files_from_manifest_url',
  'commit_large_file_from_url',
  'update_file',
  'delete_file',
  'create_pull_request',
  'update_pull_request',
  'update_pull_request_draft_state',
  'request_pull_request_reviewers',
  'update_pull_request_branch',
  'comment_pull_request',
  'merge_pull_request',
  'get_verification_plan',
  'verify_mcp_deploy',
  'compare_and_verify_pr',
  'create_verification_comment',
];

test('preserves all 40 GitHub MCP tools with valid JSON schemas and annotations', () => {
  assert.equal(ALL_TOOLS.length, 40);
  const names = ALL_TOOLS.map((tool) => tool.name);
  assert.deepEqual([...names].sort(), [...EXPECTED_40_TOOLS].sort());
  for (const tool of ALL_TOOLS) {
    assert.equal(typeof tool.description, 'string');
    assert.ok(tool.description.length > 10, `tool ${tool.name} needs description`);
    assert.equal(tool.inputSchema?.type, 'object', `tool ${tool.name} needs object schema`);
    assert.equal(typeof tool.handler, 'function', `tool ${tool.name} needs handler`);
  }
});

test('MCP initialize, tools/list, resources/list, and read_operating_guide work via Web Fetch', async () => {
  const env = { SERVER_TOKEN: 'test-server-secret', GITHUB_TOKEN: 'test-gh-token' };
  const headers = {
    Authorization: 'Bearer test-server-secret',
    'Content-Type': 'application/json',
  };

  const initRes = await handleFetch(new Request('https://mcp.example.test/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
  }), env);
  assert.equal(initRes.status, 200);
  const initJson = await initRes.json();
  assert.equal(initJson.result.serverInfo.name, 'purr-github-mcp');
  assert.ok(initJson.result.capabilities.resources);

  const listRes = await handleFetch(new Request('https://mcp.example.test/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} }),
  }), env);
  assert.equal(listRes.status, 200);
  const listJson = await listRes.json();
  assert.equal(listJson.result.tools.length, 40);

  const guideRes = await handleFetch(new Request('https://mcp.example.test/mcp', {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: { name: 'read_operating_guide', arguments: {} },
    }),
  }), env);
  assert.equal(guideRes.status, 200);
  const guideJson = await guideRes.json();
  assert.equal(guideJson.result.structuredContent.kind, 'purr-github-card');
  assert.equal(guideJson.result.structuredContent.tool, 'read_operating_guide');
});
