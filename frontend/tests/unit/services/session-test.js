import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';
import Service from '@ember/service';
import { SESSION_STORAGE_KEY } from 'land/services/session';

class MockRegionService extends Service {
  initialize() {}
  clear() {}
}

module('Unit | Service | session', function (hooks) {
  setupTest(hooks);

  hooks.beforeEach(function () {
    this.owner.register('service:region', MockRegionService);
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem('aala-impersonator-session');
  });

  hooks.afterEach(function () {
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem('aala-impersonator-session');
  });

  test('isImpersonating returns false when no impersonator session exists', function (assert) {
    const service = this.owner.lookup('service:session');
    assert.false(service.isImpersonating);
  });

  test('isImpersonating returns true when impersonator session exists on restore', function (assert) {
    const validSession = JSON.stringify({
      data: {
        authenticated: {
          user: null,
          accessToken: 'tok',
          refreshToken: null,
          regions: [],
          defaultRegionCode: null,
        },
      },
      isAuthenticated: true,
    });
    localStorage.setItem(SESSION_STORAGE_KEY, validSession);
    localStorage.setItem(
      'aala-impersonator-session',
      JSON.stringify({
        data: { authenticated: { accessToken: 'admin-tok' } },
        isAuthenticated: true,
      }),
    );

    const service = this.owner.lookup('service:session');
    assert.true(service.isImpersonating);
  });

  test('impersonate saves current in-memory session to impersonator slot and establishes new session', function (assert) {
    const originalSession = JSON.stringify({
      data: {
        authenticated: {
          user: { name: 'Admin' },
          accessToken: 'admin-token',
          refreshToken: 'admin-refresh',
          regions: [],
          defaultRegionCode: null,
        },
      },
      isAuthenticated: true,
    });
    localStorage.setItem(SESSION_STORAGE_KEY, originalSession);

    const service = this.owner.lookup('service:session');

    const newAuthData = {
      user: { name: 'Jane Agent', email: 'jane@co.com' },
      accessToken: 'agent-token',
      refreshToken: 'agent-refresh',
      regions: [],
      defaultRegionCode: null,
    };

    service.impersonate(newAuthData);

    assert.strictEqual(
      localStorage.getItem('aala-impersonator-session'),
      originalSession,
      'original session saved to impersonator slot',
    );
    assert.strictEqual(
      service.data.authenticated.accessToken,
      'agent-token',
      'active session updated to impersonated user',
    );
    assert.true(service.isAuthenticated);
    assert.true(service.isImpersonating);
  });

  test('exitImpersonation restores admin session and clears impersonator slot', async function (assert) {
    const service = this.owner.lookup('service:session');
    const adminAuthData = {
      user: { name: 'Super Admin', email: 'super@admin.com' },
      accessToken: 'admin-token',
      refreshToken: 'admin-refresh',
      regions: [],
      defaultRegionCode: null,
    };
    const savedAdminSession = JSON.stringify({
      data: { authenticated: adminAuthData },
      isAuthenticated: true,
    });
    localStorage.setItem('aala-impersonator-session', savedAdminSession);
    service.isImpersonating = true;

    await service.exitImpersonation();

    assert.strictEqual(
      service.data.authenticated.accessToken,
      'admin-token',
      'admin token restored',
    );
    assert.strictEqual(
      localStorage.getItem('aala-impersonator-session'),
      null,
      'impersonator slot cleared',
    );
    assert.false(service.isImpersonating);
  });

  test('whatsappConfigured defaults to false with no session established', function (assert) {
    const service = this.owner.lookup('service:session');
    assert.false(service.whatsappConfigured);
  });

  test('establish stores whatsappConfigured strictly: missing reads as not configured', function (assert) {
    const service = this.owner.lookup('service:session');

    service.establish({
      user: null,
      accessToken: 'tok',
      refreshToken: null,
      regions: [],
      defaultRegionCode: null,
      whatsappConfigured: true,
    });
    assert.true(service.whatsappConfigured);

    service.establish({
      user: null,
      accessToken: 'tok',
      refreshToken: null,
      regions: [],
      defaultRegionCode: null,
    });
    assert.false(
      service.whatsappConfigured,
      'a missing flag reads as not configured',
    );
  });

  test('hydrate updates whatsappConfigured from a fresh bootstrap bundle', function (assert) {
    const service = this.owner.lookup('service:session');
    service.establish({
      user: null,
      accessToken: 'tok',
      refreshToken: null,
      regions: [],
      defaultRegionCode: null,
      whatsappConfigured: false,
    });

    service.hydrate({
      user: null,
      regions: [],
      defaultRegionCode: null,
      whatsappConfigured: true,
    });

    assert.true(service.whatsappConfigured);
  });

  test('invalidate clears both session slots', async function (assert) {
    const service = this.owner.lookup('service:session');
    localStorage.setItem(SESSION_STORAGE_KEY, 'something');
    localStorage.setItem('aala-impersonator-session', 'something-else');

    service.isAuthenticated = true;
    service.data.authenticated.refreshToken = null;

    await service.invalidate();

    assert.strictEqual(localStorage.getItem(SESSION_STORAGE_KEY), null);
    assert.strictEqual(localStorage.getItem('aala-impersonator-session'), null);
  });

  test('invalidate clears locally without waiting for the server logout call', async function (assert) {
    const service = this.owner.lookup('service:session');
    service.isAuthenticated = true;
    service.data.authenticated.accessToken = 'expired-access';
    service.data.authenticated.refreshToken = 'refresh-1';

    const originalFetch = globalThis.fetch;
    let logoutCalled = false;
    let logoutOptions = null;
    globalThis.fetch = (_url, options) => {
      logoutCalled = true;
      logoutOptions = options;
      return new Promise(() => {});
    };

    try {
      await service.invalidate();
      assert.true(logoutCalled, 'server logout was requested');
      assert.deepEqual(JSON.parse(logoutOptions.body), {
        refreshToken: 'refresh-1',
      });
      assert.notOk(
        logoutOptions.headers.Authorization,
        'no access token is sent',
      );
      assert.false(service.isAuthenticated, 'local session cleared');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('invalidate with revoke false clears locally without a server call', async function (assert) {
    const service = this.owner.lookup('service:session');
    service.isAuthenticated = true;
    service.data.authenticated.refreshToken = 'refresh-1';

    const originalFetch = globalThis.fetch;
    let logoutCalled = false;
    globalThis.fetch = () => {
      logoutCalled = true;
      return Promise.resolve(new Response('{}'));
    };

    try {
      await service.invalidate({ revoke: false });
      assert.false(logoutCalled, 'no server logout');
      assert.false(service.isAuthenticated, 'local session cleared');
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test('updateTokens replaces both tokens and keeps the bundle', function (assert) {
    const service = this.owner.lookup('service:session');
    service.establish({
      user: { id: 'u1', companyId: 'c1', role: 'agent' },
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
      regions: [],
      defaultRegionCode: 'r1',
      companyName: 'Acme',
    });

    service.updateTokens({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });

    assert.strictEqual(service.data.authenticated.accessToken, 'new-access');
    assert.strictEqual(service.data.authenticated.refreshToken, 'new-refresh');
    assert.strictEqual(service.data.authenticated.companyName, 'Acme');
    const stored = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY));
    assert.strictEqual(stored.data.authenticated.refreshToken, 'new-refresh');
  });

  test('updateTokens leaves storage alone when another tab stored a different user there', function (assert) {
    const service = this.owner.lookup('service:session');
    service.establish({
      user: { id: 'admin' },
      accessToken: 'old-access',
      refreshToken: 'old-refresh',
    });
    // Another tab started impersonating and wrote that user's session.
    writeStoredPair({ id: 'impersonated' }, 'imp-access', null);

    service.updateTokens({
      accessToken: 'new-access',
      refreshToken: 'new-refresh',
    });

    assert.strictEqual(service.data.authenticated.accessToken, 'new-access');
    const stored = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY));
    assert.strictEqual(stored.data.authenticated.user.id, 'impersonated');
    assert.strictEqual(stored.data.authenticated.accessToken, 'imp-access');
  });

  test('adoptStoredTokens takes a newer pair another tab stored for the same user', function (assert) {
    const service = this.owner.lookup('service:session');
    service.establish({
      user: { id: 'u1' },
      accessToken: fakeJwt(1000),
      refreshToken: 'refresh-1',
    });
    const newer = fakeJwt(2000);
    writeStoredPair({ id: 'u1' }, newer, 'refresh-2');

    assert.true(service.adoptStoredTokens());
    assert.strictEqual(service.data.authenticated.accessToken, newer);
    assert.strictEqual(service.data.authenticated.refreshToken, 'refresh-2');
  });

  test('adoptStoredTokens ignores an older pair, the same pair or another user', function (assert) {
    const service = this.owner.lookup('service:session');
    const current = fakeJwt(2000);
    service.establish({
      user: { id: 'u1' },
      accessToken: current,
      refreshToken: 'refresh-2',
    });

    assert.false(service.adoptStoredTokens(), 'same pair');

    writeStoredPair({ id: 'u1' }, fakeJwt(1000), 'refresh-1');
    assert.false(service.adoptStoredTokens(), 'older pair');

    writeStoredPair({ id: 'u2' }, fakeJwt(3000), 'refresh-other');
    assert.false(service.adoptStoredTokens(), 'another user');

    assert.strictEqual(service.data.authenticated.accessToken, current);
    assert.strictEqual(service.data.authenticated.refreshToken, 'refresh-2');
  });

  test('needsOnboarding is true for a company with no name or no default region', function (assert) {
    const service = this.owner.lookup('service:session');
    const user = { id: 'u1', companyId: 'c1', role: 'company_admin' };

    service.establish({
      user,
      regions: [],
      defaultRegionCode: '',
      companyName: '',
    });
    assert.true(service.needsOnboarding, 'brand new company');

    service.establish({
      user,
      regions: [],
      defaultRegionCode: '',
      companyName: 'Acme',
    });
    assert.true(service.needsOnboarding, 'named, no region');

    service.establish({
      user,
      regions: [],
      defaultRegionCode: 'dubai',
      companyName: '',
    });
    assert.true(service.needsOnboarding, 'region, no name');

    service.establish({
      user,
      regions: [],
      defaultRegionCode: 'dubai',
      companyName: 'Acme',
    });
    assert.false(service.needsOnboarding, 'both set');
  });

  test('needsOnboarding is false without a company or a session', function (assert) {
    const service = this.owner.lookup('service:session');
    assert.false(service.needsOnboarding, 'no session');

    service.establish({
      user: { id: 'sa', companyId: null, role: 'super_admin' },
      regions: [],
      defaultRegionCode: '',
      companyName: null,
    });
    assert.false(service.needsOnboarding, 'super admin');
  });

  test('hydrate stores companyName from the bootstrap bundle', function (assert) {
    const service = this.owner.lookup('service:session');
    const user = { id: 'u1', companyId: 'c1', role: 'company_admin' };
    service.establish({
      user,
      regions: [],
      defaultRegionCode: '',
      companyName: '',
    });

    service.hydrate({
      user,
      regions: [],
      defaultRegionCode: 'dubai',
      companyName: 'Acme',
    });

    assert.strictEqual(service.data.authenticated.companyName, 'Acme');
    assert.false(service.needsOnboarding);
  });
});

function fakeJwt(expSeconds) {
  const encode = (value) =>
    btoa(JSON.stringify(value))
      .replace(/\+/g, '-')
      .replace(/\//g, '_')
      .replace(/=+$/, '');
  return `${encode({ alg: 'HS256' })}.${encode({ exp: expSeconds })}.sig`;
}

function writeStoredPair(user, accessToken, refreshToken) {
  localStorage.setItem(
    SESSION_STORAGE_KEY,
    JSON.stringify({
      data: { authenticated: { user, accessToken, refreshToken } },
      isAuthenticated: true,
    }),
  );
}
