import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
// @ts-expect-error preview server is plain ESM without a published types entry
import { safeApiTarget } from '../preview-server.mjs';
import { defaultApiBase } from '../src/core/runtime';

describe('preview proxy and runtime api base', () => {
  it('only forwards safe read-only /api paths to the live host', () => {
    assert.equal(
      safeApiTarget('/api/data?index=sox'),
      'https://limuxiu.xyz/api/data?index=sox'
    );
    assert.equal(safeApiTarget('/api/../secret'), null);
    assert.equal(safeApiTarget('/index.html'), null);
  });

  it('keeps the native default on the live API host outside the browser', () => {
    assert.equal(defaultApiBase(), 'https://limuxiu.xyz');
  });
});
