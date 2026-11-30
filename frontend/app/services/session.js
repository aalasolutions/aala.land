import Service, { service } from '@ember/service';
import { tracked } from '@glimmer/tracking';
import config from 'land/config/environment';
import { tokenExpiresAt } from 'land/utils/token-expiry';

export const SESSION_STORAGE_KEY = 'aala-session';

// The stored session, or null when it is missing or malformed.
function readStoredSession() {
  try {
    const session = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY));
    return session?.data?.authenticated ? session : null;
  } catch {
    return null;
  }
}

export default class SessionService extends Service {
  @service router;
  @service region;

  @tracked isAuthenticated = false;
  @tracked isImpersonating = false;
  @tracked data = {
    authenticated: {
      user: null,
      accessToken: null,
      refreshToken: null,
      regions: [],
      defaultRegionCode: null,
      companyName: null,
      subscriptionTier: null,
      lockState: null,
      whatsappConfigured: false,
    },
  };

  constructor() {
    super(...arguments);
    this.restoreFromStorage();
  }

  /** Tenant write-lock state from the auth bundle, used to render the lock/grace banner. */
  get lockState() {
    return this.data.authenticated?.lockState ?? null;
  }

  // Strict: missing or false both mean not configured; only the server knows env validity.
  get whatsappConfigured() {
    return this.data.authenticated?.whatsappConfigured === true;
  }

  // A new company has an empty name and no default region until onboarding saves them.
  get needsOnboarding() {
    const authData = this.data.authenticated;
    if (!this.isAuthenticated || !authData?.user?.companyId) return false;
    return authData.companyName === '' || !authData.defaultRegionCode;
  }

  restoreFromStorage() {
    if (localStorage.getItem(SESSION_STORAGE_KEY)) {
      try {
        const session = readStoredSession();
        if (!session) throw new Error('Invalid session structure');
        this.data = session.data;
        this.isAuthenticated = !!session.isAuthenticated;

        const authData = this.data.authenticated;
        if (authData.regions) {
          this.region.initialize(
            authData.regions,
            authData.defaultRegionCode || null,
          );
        }
        this.isImpersonating = !!localStorage.getItem(
          'aala-impersonator-session',
        );
      } catch {
        localStorage.removeItem(SESSION_STORAGE_KEY);
        localStorage.removeItem('aala-region');
        localStorage.removeItem('aala-impersonator-session');
      }
    }
  }

  saveToStorage() {
    localStorage.setItem(
      SESSION_STORAGE_KEY,
      JSON.stringify({
        data: this.data,
        isAuthenticated: this.isAuthenticated,
      }),
    );
  }

  establish(authData) {
    this.data = {
      authenticated: {
        user: authData.user,
        accessToken: authData.accessToken,
        refreshToken: authData.refreshToken,
        regions: authData.regions || [],
        defaultRegionCode: authData.defaultRegionCode || null,
        companyName: authData.companyName ?? null,
        subscriptionTier: authData.subscriptionTier ?? null,
        lockState: authData.lockState ?? null,
        whatsappConfigured: authData.whatsappConfigured === true,
      },
    };
    this.isAuthenticated = true;
    this.saveToStorage();

    this.region.initialize(
      authData.regions || [],
      authData.defaultRegionCode || null,
    );
  }

  // Syncs user/regions/tier from a fresh profile fetch without touching tokens.
  hydrate(bundle) {
    this.data = {
      authenticated: {
        ...this.data.authenticated,
        user: bundle.user,
        regions: bundle.regions || [],
        defaultRegionCode: bundle.defaultRegionCode || null,
        companyName: bundle.companyName ?? null,
        subscriptionTier: bundle.subscriptionTier ?? null,
        lockState: bundle.lockState ?? null,
        whatsappConfigured: bundle.whatsappConfigured === true,
      },
    };
    this.saveToStorage();

    this.region.initialize(
      bundle.regions || [],
      bundle.defaultRegionCode || null,
    );
  }

  // Stores a rotated token pair; storage is skipped when another tab now holds a different user there.
  updateTokens({ accessToken, refreshToken }) {
    this.data = {
      authenticated: { ...this.data.authenticated, accessToken, refreshToken },
    };
    const storedUserId = readStoredSession()?.data.authenticated.user?.id;
    if (storedUserId === this.data.authenticated.user?.id) {
      this.saveToStorage();
    }
  }

  // Tabs share storage: adopts a pair another tab rotated for the same user; true when adopted.
  adoptStoredTokens() {
    const stored = readStoredSession()?.data.authenticated;
    const current = this.data.authenticated;
    if (
      !this.isAuthenticated ||
      !stored?.accessToken ||
      !current?.user?.id ||
      stored.user?.id !== current.user.id ||
      stored.accessToken === current.accessToken ||
      (tokenExpiresAt(stored.accessToken) ?? 0) <
        (tokenExpiresAt(current.accessToken) ?? 0)
    ) {
      return false;
    }
    this.data = {
      authenticated: {
        ...current,
        accessToken: stored.accessToken,
        refreshToken: stored.refreshToken,
      },
    };
    return true;
  }

  impersonate(authData) {
    const snapshot = JSON.stringify({
      data: this.data,
      isAuthenticated: this.isAuthenticated,
    });
    localStorage.setItem('aala-impersonator-session', snapshot);
    this.isImpersonating = true;
    this.establish(authData);
  }

  async exitImpersonation() {
    const saved = localStorage.getItem('aala-impersonator-session');
    if (!saved) {
      this.isImpersonating = false;
      localStorage.removeItem('aala-impersonator-session');
      return;
    }

    localStorage.removeItem('aala-impersonator-session');
    this.isImpersonating = false;

    try {
      const session = JSON.parse(saved);
      const authData = session?.data?.authenticated;
      if (!authData?.accessToken) throw new Error('Invalid session shape');
      this.establish(authData);
    } catch {
      await this.invalidate();
    }
  }

  async authenticate(method, email, password) {
    if (method === 'authenticator:credentials') {
      try {
        const response = await fetch(`${config.APP.API_BASE}/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password }),
        });

        if (!response.ok) {
          throw new Error('Login failed');
        }

        const { data } = await response.json();
        this.establish(data);
      } catch (error) {
        this.isAuthenticated = false;
        throw error;
      }
    }
  }

  // revoke false: another tab already logged out, so the server call is skipped.
  async invalidate({ revoke = true } = {}) {
    if (revoke && this.data.authenticated?.refreshToken) {
      // Fire-and-forget: local cleanup and the redirect never wait on the network.
      fetch(`${config.APP.API_BASE}/auth/logout`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          refreshToken: this.data.authenticated.refreshToken,
        }),
      }).catch(() => {});
    }

    this.isAuthenticated = false;
    this.isImpersonating = false;
    this.data = {
      authenticated: {
        user: null,
        accessToken: null,
        refreshToken: null,
        regions: [],
        defaultRegionCode: null,
        companyName: null,
        subscriptionTier: null,
        whatsappConfigured: false,
      },
    };
    localStorage.removeItem(SESSION_STORAGE_KEY);
    localStorage.removeItem('aala-impersonator-session');
    this.region.clear();
  }

  requireAuthentication(transition, routeName) {
    if (!this.isAuthenticated) {
      this.router.transitionTo(routeName);
    }
  }
}
