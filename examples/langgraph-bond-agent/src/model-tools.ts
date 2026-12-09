import assert from 'node:assert/strict';
import { usd } from './local.js';

export type AgentMode = 'guided' | 'autonomous';
type McpTool = {
  name: string;
  description?: string;
  inputSchema: { type: 'object'; properties?: Record<string, unknown>; [key: string]: unknown };
};

export function agentMode(value = 'guided'): AgentMode {
  assert(value === 'guided' || value === 'autonomous', 'AGENT_MODE must be guided or autonomous.');
  return value;
}

export function stageTools(
  listed: McpTool[], mode: AgentMode, next: string, bound: Record<string, string>,
) {
  if (mode === 'autonomous') {
    const names = ['wallet_status', 'bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle'];
    const tools = names.map((name) => {
      const tool = listed.find((item) => item.name === name);
      assert(tool, 'MCP server must expose ' + name);
      return { type: 'function' as const, function: {
        name: tool.name, description: tool.description, parameters: tool.inputSchema,
      } };
    });
    return { tools, options: { parallel_tool_calls: false } };
  }
  const tool = listed.find((item) => item.name === next);
  assert(tool, 'MCP server must expose ' + next);
  const parameters = { ...tool.inputSchema, properties: Object.fromEntries(
    Object.entries(tool.inputSchema.properties ?? {}).map(([key, schema]) => [key,
      key in bound ? { ...(schema as Record<string, unknown>), const: bound[key] } : schema]),
  ) };
  return {
    tools: [{ type: 'function' as const, function: { name: tool.name, description: tool.description, parameters } }],
    options: { tool_choice: { type: 'function' as const, function: { name: next } }, parallel_tool_calls: false },
  };
}

export function stageInstruction(
  mode: AgentMode, next: string, seller: string, input: string, deal: string,
): string | undefined {
  if (mode === 'autonomous') return undefined;
  return 'Next stage: call ' + next + ' exactly once. Seller ' + seller
    + '; input ' + JSON.stringify(input) + '; current deal ' + (deal || '(not opened)') + '.';
}

// The seller-default scene may observe a missing delivery before attempting
// settlement. Only a read-only probe is added; no extra signing call is allowed.
export function sceneCall(
  mode: AgentMode, noDelivery: boolean, beforeAdvance: boolean, expected: string | undefined,
  name: string, extraBalanceReads: number,
): 'required' | 'missing-delivery-probe' | 'balance-probe' {
  if (expected !== undefined && name === expected) return 'required';
  if (mode === 'autonomous' && noDelivery && beforeAdvance
      && expected === 'bond_v2_settle' && name === 'bond_v2_result') {
    return 'missing-delivery-probe';
  }
  if (mode === 'autonomous' && expected !== undefined && name === 'wallet_status'
      && extraBalanceReads < 3) return 'balance-probe';
  throw new Error('Unexpected tool: stop before invoking it. The action is not allowed in the current protocol state.');
}

export function checkMissingDelivery(result: Record<string, unknown>, deal: string): void {
  assert.equal(result.result, 'not_delivered', 'The demo must explicitly report non-delivery.');
  assert.equal(result.httpStatus, 503, 'Only the demo seller non-delivery response is allowed.');
  assert.equal(result.deal, deal, 'Non-delivery must refer to the opened deal.');
}


// A final balance read is already performed by the harness after settlement.
// Only guided mode requires redundant initial and final wallet_status calls.
export function sceneStages(mode: AgentMode, noDelivery: boolean): string[] {
  const calls = noDelivery
    ? ['bond_v2_quote', 'bond_v2_start', 'bond_v2_settle', 'bond_v2_settle']
    : ['bond_v2_quote', 'bond_v2_start', 'bond_v2_result', 'bond_v2_accept', 'bond_v2_settle'];
  return mode === 'guided' ? ['wallet_status', ...calls, 'wallet_status'] : calls;
}

export function settlementObservation(before: bigint, opened: bigint, final: bigint) {
  return {
    source: 'harness-verified wallet_status reads on the local fork',
    buyerBeforeUSDC: usd(before),
    buyerAfterOpenUSDC: usd(opened),
    buyerAfterSettleUSDC: usd(final),
    buyerNetUSDC: usd(final - before),
  };
}


// Validate the actual model-generated arguments before any MCP call. Rejected
// proposals are never sent to the server or repaired by substituting arguments.
export function validateArguments(name: string, args: Record<string, unknown>,
    seller: string, input: string, deal: string): void {
  const required: Record<string, Record<string, string>> = {
    wallet_status: {},
    bond_v2_quote: { url: seller },
    bond_v2_start: { url: seller, input },
    bond_v2_result: { url: seller, deal },
    bond_v2_accept: { url: seller, deal },
    bond_v2_settle: { deal },
  };
  const wanted = required[name];
  assert(wanted && Object.hasOwn(required, name), 'Unknown or forbidden tool.');
  for (const [key, value] of Object.entries(wanted)) {
    assert(value !== '', 'A deal must be opened before a deal action.');
    assert(args[key] === value, 'Invalid ' + key + '; use the exact value from the trusted task or observed result: ' + JSON.stringify(value));
  }
  assert.deepEqual(Object.keys(args).sort(), Object.keys(wanted).sort(), 'Unexpected or missing tool arguments.');
}

export function validateSettlementReport(content: unknown,
    measured: ReturnType<typeof settlementObservation>, noDelivery: boolean): void {
  assert(typeof content === 'string', 'The model must report the measured balances.');
  let report: Record<string, unknown>;
  try { report = JSON.parse(content.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')); }
  catch { throw new Error('Report must be one JSON object.'); }
  assert(report && typeof report === 'object' && !Array.isArray(report), 'Report must be an object.');
  for (const key of ['buyerBeforeUSDC', 'buyerAfterOpenUSDC', 'buyerAfterSettleUSDC', 'buyerNetUSDC'] as const) {
    assert(typeof report[key] === 'string' && report[key] === measured[key],
      'Report mismatch for ' + key + ': copy the measured value exactly, including a negative sign.');
  }
  assert.equal(report.outcome, noDelivery ? 'deposit_and_seller_bond_returned' : 'verified_delivery_accepted_and_closed',
    'Report must state the observed outcome.');
}
