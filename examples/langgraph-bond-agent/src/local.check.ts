import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDelta, localUrl, usdc, usd } from './local.js';
import { agentMode, stageInstruction, stageTools } from './model-tools.js';

test('only loopback HTTP origins can reach the fork or seller', () => {
  for (const value of ['http://127.0.0.1:8899', 'http://localhost:8791', 'http://[::1]:8899']) {
    assert.equal(localUrl(value).protocol, 'http:');
  }
  for (const value of ['https://api.mainnet-beta.solana.com', 'http://example.com', 'http://127.0.0.1.example.com',
    'file:///tmp/key', 'http://user:pass@localhost', 'http://localhost/paid', 'http://localhost?rpc=mainnet']) {
    assert.throws(() => localUrl(value));
  }
});

test('balance checks use exact USDC base units and reject missing data', () => {
  assert.equal(usdc('5 USDC'), 5_000_000n);
  assert.equal(usdc('0.000001 USDC'), 1n);
  assert.equal(usd(-200_000n), '-0.200000');
  assert.throws(() => usdc(undefined));
  assert.throws(() => usdc('1.0000001 USDC'));
  assert.throws(() => checkDelta(5_000_000n, 5_500_001n, 500_000n, 'wrong balance'));
});

const names = ['wallet_status', 'bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle'];
const listedTools = [...names, 'send_payment'].map((name) => ({
  name, description: name,
  inputSchema: { type: 'object' as const, properties: {
    url: { type: 'string' }, input: { type: 'string' }, deal: { type: 'string' },
  } },
}));
const bound = { url: 'http://127.0.0.1:8791', input: 'no-deliver', deal: 'opened-deal' };

test('autonomous mode exposes all scene tools at every stage without forcing choice or arguments', () => {
  const original = structuredClone(listedTools);
  for (const next of names) {
    const binding = stageTools(listedTools, 'autonomous', next, bound);
    assert.deepEqual(binding.tools.map((tool) => tool.function.name), names);
    assert(!('tool_choice' in binding.options), 'Model must choose its own tool.');
    assert.equal(binding.options.parallel_tool_calls, false);
    for (const tool of binding.tools) {
      assert.deepEqual(tool.function.parameters, original.find((item) => item.name === tool.function.name)!.inputSchema);
    }
  }
  assert.deepEqual(listedTools, original, 'Do not mutate MCP schemas shared with other runs.');
});

test('guided mode retains its original single tool and constrained public identifiers', () => {
  const binding = stageTools(listedTools, 'guided', 'bond_v2_start', bound);
  assert.deepEqual(binding.tools.map((tool) => tool.function.name), ['bond_v2_start']);
  assert.deepEqual(binding.options, {
    tool_choice: { type: 'function', function: { name: 'bond_v2_start' } }, parallel_tool_calls: false,
  });
  const properties = binding.tools[0].function.parameters.properties as Record<string, { const?: string }>;
  assert.equal(properties.url.const, bound.url);
  assert.equal(properties.input.const, bound.input);
});

test('mode defaults remain explicit and invalid modes fail closed', () => {
  assert.equal(agentMode(), 'guided');
  assert.equal(agentMode('autonomous'), 'autonomous');
  assert.throws(() => agentMode('typo'), /AGENT_MODE/);
});

test('autonomous mode has no per-stage next-tool instruction', () => {
  for (const next of names) {
    assert.equal(stageInstruction('autonomous', next, bound.url, bound.input, bound.deal), undefined);
  }
  assert.match(stageInstruction('guided', 'bond_v2_start', bound.url, bound.input, bound.deal)!, /Next stage: call bond_v2_start/);
});

test('an incomplete MCP tool set fails before model inference', () => {
  assert.throws(() => stageTools(listedTools.filter((tool) => tool.name !== 'bond_v2_accept'),
    'autonomous', 'wallet_status', bound), /MCP server must expose bond_v2_accept/);
});
