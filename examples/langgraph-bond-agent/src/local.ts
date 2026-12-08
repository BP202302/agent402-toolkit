// This example only consumes the throwaway configuration produced by demo.ts --serve.
// It never reads a wallet key, creates a wallet, or changes the payment implementation.
export function localUrl(value: string): URL {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('Only an HTTP loopback origin is allowed.');
  }
  return url;
}

export function usdc(value: unknown): bigint {
  if (typeof value !== 'string') throw new Error('Missing USDC balance.');
  const match = /^(\d+)(?:\.(\d{1,6}))? USDC$/.exec(value);
  if (!match) throw new Error('Invalid USDC balance.');
  return BigInt(match[1]) * 1_000_000n + BigInt((match[2] ?? '').padEnd(6, '0'));
}

export function usd(value: bigint): string {
  const abs = value < 0n ? -value : value;
  return `${value < 0n ? '-' : ''}${abs / 1_000_000n}.${String(abs % 1_000_000n).padStart(6, '0')}`;
}

export function checkDelta(before: bigint, after: bigint, expected: bigint, label: string): void {
  if (after - before !== expected) throw new Error(`${label}: expected ${usd(expected)}, got ${usd(after - before)} USDC`);
  console.log(`PASS ${label}: ${usd(before)} -> ${usd(after)} USDC (delta ${usd(expected)})`);
}
