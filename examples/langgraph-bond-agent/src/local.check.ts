import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDelta, localUrl, usdc, usd } from './local.js';
import { agentMode, checkMissingDelivery, sceneCall, sceneStages, settlementObservation, stageInstruction, stageTools, validateArguments, validateSettlementReport } from './model-tools.js';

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


test('autonomous seller-default scene permits an explicit missing-work probe before settlement', () => {
  assert.equal(sceneCall('autonomous', true, true, 'bond_v2_settle', 'bond_v2_result', 0), 'missing-delivery-probe');
  assert.equal(sceneCall('autonomous', true, true, 'bond_v2_settle', 'bond_v2_settle', 0), 'required');
  checkMissingDelivery({ result: 'not_delivered', httpStatus: 503, deal: 'opened-deal' }, 'opened-deal');
  for (const bad of [{ result: 'verified', httpStatus: 503, deal: 'opened-deal' },
    { result: 'not_delivered', httpStatus: 401, deal: 'opened-deal' },
    { result: 'not_delivered', httpStatus: 503, deal: 'other-deal' }]) {
    assert.throws(() => checkMissingDelivery(bad, 'opened-deal'));
  }
});

test('bounded balance probes do not bypass payment guards', () => {
  assert.equal(sceneCall('autonomous', true, true, 'bond_v2_settle', 'wallet_status', 0), 'balance-probe');
  for (const call of ['bond_v2_accept', 'bond_v2_start', 'send_payment']) {
    assert.throws(() => sceneCall('autonomous', true, true, 'bond_v2_settle', call, 0), /Unexpected tool/);
  }
  assert.throws(() => sceneCall('autonomous', true, false, 'bond_v2_settle', 'bond_v2_result', 0));
  assert.throws(() => sceneCall('autonomous', true, true, 'bond_v2_settle', 'wallet_status', 3));
  assert.throws(() => sceneCall('guided', true, true, 'bond_v2_settle', 'bond_v2_result', 0));
  assert.throws(() => sceneCall('autonomous', false, false, 'bond_v2_accept', 'bond_v2_result', 0));
});


test('autonomous scenes can quote first and finish without redundant wallet calls', () => {
  for (const noDelivery of [true, false]) {
    const autonomous = sceneStages('autonomous', noDelivery);
    assert.equal(autonomous.at(-1), 'bond_v2_settle');
    assert.equal(autonomous[0], 'bond_v2_quote');
    assert.deepEqual(sceneStages('guided', noDelivery), ['wallet_status', ...autonomous, 'wallet_status']);
    assert.equal(sceneCall('autonomous', noDelivery, true, 'bond_v2_quote', 'wallet_status', 0), 'balance-probe');
    assert.equal(sceneCall('autonomous', noDelivery, true, 'bond_v2_quote', 'bond_v2_quote', 0), 'required');
    assert.throws(() => sceneCall('autonomous', noDelivery, false, undefined, 'wallet_status', 0));
  }
});

test('settlement observations contain actual measured before/open/after balances and signed net', () => {
  assert.deepEqual(settlementObservation(5_000_000n, 4_800_000n, 5_500_000n), {
    source: 'harness-verified wallet_status reads on the local fork',
    buyerBeforeUSDC: '5.000000', buyerAfterOpenUSDC: '4.800000',
    buyerAfterSettleUSDC: '5.500000', buyerNetUSDC: '0.500000',
  });
  const delivered = settlementObservation(5_500_000n, 5_300_000n, 3_000_000n);
  assert.equal(delivered.buyerNetUSDC, '-2.500000');
  assert.equal(delivered.buyerAfterSettleUSDC, '3.000000');
});


test('invalid model proposals fail before MCP and are never repaired by substituting arguments', () => {
  const seller = 'http://127.0.0.1:18791';
  validateArguments('bond_v2_quote', { url: seller }, seller, 'no-deliver', '');
  validateArguments('bond_v2_start', { url: seller, input: 'no-deliver' }, seller, 'no-deliver', '');
  validateArguments('bond_v2_settle', { deal: 'real-deal' }, seller, 'no-deliver', 'real-deal');
  for (const args of [{ url: 'http://127.0.0.0.1:18791' }, { url: 'https://example.com' }, {}, { url: seller, extra: true }]) {
    assert.throws(() => validateArguments('bond_v2_quote', args, seller, 'no-deliver', ''));
  }
  assert.throws(() => validateArguments('bond_v2_settle', { deal: 'wrong-deal' }, seller, 'no-deliver', 'real-deal'));
  assert.throws(() => validateArguments('bond_v2_accept', { url: seller, deal: '' }, seller, 'no-deliver', ''));
  assert.throws(() => validateArguments('bond_v2_start', { url: seller, input: 'wrong-job' }, seller, 'no-deliver', ''));
});

test('the model report must copy exact balances and net, not confuse refund with profit', () => {
  const measured = settlementObservation(5_000_000n, 4_800_000n, 5_500_000n);
  const { source, ...amounts } = measured;
  const report = { ...amounts, outcome: 'deposit_and_seller_bond_returned' };
  validateSettlementReport(JSON.stringify(report), measured, true);
  assert.throws(() => validateSettlementReport(JSON.stringify({ ...report, buyerNetUSDC: '0.700000' }), measured, true));
  const delivered = settlementObservation(5_500_000n, 5_300_000n, 3_000_000n);
  const { source: _, ...paid } = delivered;
  validateSettlementReport(JSON.stringify({ ...paid, outcome: 'verified_delivery_accepted_and_closed' }), delivered, false);
  assert.throws(() => validateSettlementReport(JSON.stringify({ ...paid, buyerNetUSDC: '2.500000', outcome: 'verified_delivery_accepted_and_closed' }), delivered, false));
});
