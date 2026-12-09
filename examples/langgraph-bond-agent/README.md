# LangGraph buyer agent: a seller bond on a local fork

This example uses a real tool-calling model in a LangGraph workflow to buy two
jobs through the original `@agent402-dev/pay-mcp` stdio MCP server. The seller,
throwaway wallets, deployed Bond v2 program and fork setup come from
[`bond-v2-demo`](../../packages/pay-mcp/examples/bond-v2-demo).

The two runs are:

- `no-deliver`: the model quotes and opens a job, tries settling early (refused),
  or checks the missing delivery, and settles after the harness advances the fork clock past `deliver_by + grace`.
  The buyer locks 0.2 USDC, receives 0.7 USDC at settlement, and nets +0.5 USDC.
- `DELIVER THIS JOB`: the model quotes and opens, calls `bond_v2_result` to verify
  the work against the seller's on-chain output hash, accepts, and settles to close
  the deal. The buyer nets -2.5 USDC; the seller nets +2.5 USDC. The second job uses an uppercase literal input to avoid confusing input with output; it still requires the original MCP verification against the on-chain hash and seller signature.

The model generates every MCP tool call and its arguments. The default
mode is the original guided workflow: LangGraph exposes the next protocol tool
and constrains its seller URL, job input and returned deal. Select
`AGENT_MODE=autonomous` to expose all five Bond v2 tools plus `wallet_status` on
every model turn, with the MCP server's original schemas and no forced tool
choice or constant-bound arguments. In autonomous mode, the initial prompt
describes the task and protocol, but there are no per-stage next-tool messages.
The model must choose each call and copy the identifiers from the actual results. The harness supplies the observed starting balance and the verified before/open/after balances with completed settlement. The autonomous agent may read its wallet, but need not make redundant initial or final wallet calls.

Both modes retain the tools-node checks for seller, input, deal, ordering and
returned outcome. Autonomous mode permits an explicit missing-delivery probe instead of the early refused settlement and up to three optional balance observations. The fork clock advance is a real harness observation, not a forced next-tool instruction. Invalid tool proposals are rejected before reaching MCP, with at most three guard rejections per autonomous scene. The model must correct its own proposed arguments; the harness never substitutes them or retries an executed payment. The model reports the measured balances in JSON; incorrect reports are rejected and at most two reporting-only retries are allowed. There are no
simulated model responses or payment fallbacks. The harness reads actual
balances through MCP and local RPC, checks both parties' exact changes in USDC
base units, and checks that each settled deal account is closed. It never retries
an uncertain payment call.

**Validation status:** 13/13 offline checks and TypeScript typecheck passed.
Both autonomous real-model scenes completed on the same local Surfpool fork
with Qwen3-1.7B-Q8_0. In the non-delivery scene the buyer went from 5.0 to
4.8 to 5.5 USDC (net +0.5); in the delivered scene the buyer went from 5.5
to 5.3 to 3.0 USDC (net -2.5). Both deal accounts closed. Full actual
autonomous output is in PR #29. Earlier guided output is historical only.

## Requirements

- Node.js 20+ (tested with 22.23.3), npm and git.
- Surfpool (tested with 1.9.0), with internet access to **read** mainnet state.
- A local model server exposing the OpenAI-compatible chat-completions API and
  supporting function calling. This example uses **Qwen3-1.7B-Q8_0** from
  [`Qwen/Qwen3-1.7B-GGUF`](https://huggingface.co/Qwen/Qwen3-1.7B-GGUF), revision
  `90862c4b9d2787eaed51d12237eafdfe7c5f6077`, served by **llama.cpp b13075**.
  Model inference needs no hosted API account or API key.

The dependency versions are pinned in `package.json` and `package-lock.json`:
LangGraph 1.7.7, LangChain Core 1.5.2, LangChain OpenAI adapter 1.8.6, MCP SDK
1.32.2, tsx 4.23.15 and TypeScript 5.9.3. The adapter talks to the local model;
it does not call OpenAI.

## Run from a fresh clone

```sh
git clone https://github.com/agent402-dev/agent402-toolkit
cd agent402-toolkit
npm ci --ignore-scripts
cd examples/langgraph-bond-agent
npm ci --ignore-scripts
npm run typecheck
npm test
cd ../..
```

Keep the following services running in separate terminals.

**1. Local fork:**

```sh
surfpool start --network mainnet --no-tui
```

For Linux ARM64, the official Surfpool container also works:

```sh
docker run --rm --platform linux/arm64 \
  -p 127.0.0.1:8899:8899 -p 127.0.0.1:8900:8900 \
  --entrypoint /bin/surfpool \
  surfpool/surfpool@sha256:261d49dcd0b401668e9a4b3323a5d9ab4dbe49712656490c93a3331a3fbf5027 \
  start --network mainnet --no-tui
```

**2. Original demo seller, from the repository root:**

```sh
npx tsx packages/pay-mcp/examples/bond-v2-demo/demo.ts --serve
```

It prints the path `/tmp/bond-v2-demo-…/mcp-config.json`. Keep that session alive
and pass that exact path to the agent below. The config references the demo's
throwaway buyer key; do not copy or commit the config or key file.

**3. Local model:** download `Qwen3-1.7B-Q8_0.gguf` from the model revision above
outside the checkout, and use a native build from the
[llama.cpp b13075 release](https://github.com/ggml-org/llama.cpp/releases/tag/b13075):

```sh
llama-server -m /path/to/Qwen3-1.7B-Q8_0.gguf \
  --alias qwen3-1.7b --host 127.0.0.1 --port 8081 \
  --jinja --ctx-size 8192 --parallel 1 --threads 2 \
  --chat-template-kwargs '{"enable_thinking":false}'
```

**4. Agent, starting at the repository root:**

```sh
cd examples/langgraph-bond-agent
npm start -- /tmp/bond-v2-demo-REPLACE/mcp-config.json
```

To request the unforced mode, use a fresh demo session and run the same example
with `AGENT_MODE=autonomous`. The mode is printed in the run header and every
model record. Capture both scenes' complete real output; it is required to
validate this mode. An invalid AGENT_MODE is rejected before starting MCP.

It prints the model's actual tool calls, full MCP results, token usage, balance
checks and final report for both runs. Success ends with
`ALL CHECKS PASSED (both real model runs; local fork only; mode ...)`.
CPU inference can take several minutes. The model must support tool calling; an unavailable model is an
error, not a scripted demonstration. `MODEL` changes the local model alias;
`MODEL_ORIGIN` changes its HTTP loopback origin (default `http://127.0.0.1:8081`).

Use a **fresh demo session** for a repeat run so its throwaway balances and daily
spending history start clean. If the demo seller uses another local port, set
`SELLER_URL` to that origin; it must match the config's existing allowlist.

## Local fork guards and cleanup

The example rejects non-loopback RPC, seller and model origins before starting
MCP. It uses the printed config unchanged except for
`X402_BOND_CONFIRM_ABOVE_USD=3`, the issue's explicitly permitted local-fork setting
for MCP clients without elicitation. All printed spending limits and allowlists
are preserved. It does not read the key file, modify payment code, or support a
mainnet RPC mode. The original demo refuses non-local RPC and creates/funds both
wallets only on the fork. Fork transaction signatures are not mainnet transactions.

After the run, stop the demo with Ctrl+C (or `POST http://127.0.0.1:8791/stop`);
the original demo deletes its temporary buyer key and config. Stop Surfpool and
the model server too. No real funds are used.

Task: https://github.com/agent402-dev/agent402-toolkit/issues/26
