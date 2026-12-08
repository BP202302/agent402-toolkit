import assert from 'node:assert/strict';
import { test } from 'node:test';
import { checkDelta, localUrl, usdc, usd } from './local.js';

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
