import assert from 'node:assert/strict';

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
