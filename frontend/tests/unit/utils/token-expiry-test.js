import { module, test } from 'qunit';
import { tokenExpiresAt } from 'land/utils/token-expiry';

function jwt(payload) {
  const encode = (value) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode(payload)}.signature`;
}

module('Unit | Utility | token-expiry', function () {
  test('returns the exp claim in milliseconds', function (assert) {
    assert.strictEqual(tokenExpiresAt(jwt({ exp: 1900000000 })), 1900000000000);
  });

  test('returns null for a token without exp', function (assert) {
    assert.strictEqual(tokenExpiresAt(jwt({ sub: 'u1' })), null);
  });

  test('returns null for missing or malformed tokens', function (assert) {
    assert.strictEqual(tokenExpiresAt(null), null);
    assert.strictEqual(tokenExpiresAt(''), null);
    assert.strictEqual(tokenExpiresAt('not-a-jwt'), null);
    assert.strictEqual(tokenExpiresAt('a.%%%.c'), null);
  });
});
