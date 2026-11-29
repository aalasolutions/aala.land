import { module, test } from 'qunit';
import { setupTest } from 'land/tests/helpers';
import Service from '@ember/service';

class MockSessionService extends Service {
  isAuthenticated = false;
  whatsappConfigured = false;
}

class MockRouterService extends Service {
  currentRouteName = null;
  transitions = [];
  on() {}
  off() {}
  refreshes = 0;
  transitionTo(...args) {
    this.transitions.push(args);
  }
  refresh() {
    this.refreshes++;
  }
}

module('Unit | Controller | application', function (hooks) {
  setupTest(hooks);

  hooks.beforeEach(function () {
    this.owner.register('service:session', MockSessionService);
    this.owner.register('service:router', MockRouterService);
  });

  function makeController(ctx) {
    const controller = ctx.owner.lookup('controller:application');
    // Pins isNarrow directly instead of relying on matchMedia, which depends on the test viewport.
    controller.isNarrow = false;
    return controller;
  }

  test('whatsappDisabled tracks session.whatsappConfigured only', function (assert) {
    const controller = makeController(this);

    controller.session.whatsappConfigured = false;
    assert.true(controller.whatsappDisabled);

    controller.session.whatsappConfigured = true;
    assert.false(controller.whatsappDisabled);
  });

  test('whatsappTooltip carries the ruling message when disabled, collapsed or not', function (assert) {
    const controller = makeController(this);
    controller.session.whatsappConfigured = false;

    controller.uiSettings.sidebarCollapsed = false;
    assert.strictEqual(
      controller.whatsappTooltip,
      'WhatsApp is not configured. Check system variables or contact your admin.',
    );

    controller.uiSettings.sidebarCollapsed = true;
    assert.strictEqual(
      controller.whatsappTooltip,
      'WhatsApp is not configured. Check system variables or contact your admin.',
      'disabled message wins even collapsed',
    );
  });

  test('whatsappTooltip is empty once configured: the collapsed rail shows the label itself', function (assert) {
    const controller = makeController(this);
    controller.session.whatsappConfigured = true;

    controller.uiSettings.sidebarCollapsed = true;
    assert.strictEqual(controller.whatsappTooltip, null);

    controller.uiSettings.sidebarCollapsed = false;
    assert.strictEqual(controller.whatsappTooltip, null);
  });

  module('whatsapp socket', function (nested) {
    nested.beforeEach(function () {
      this.owner.register(
        'service:whatsapp',
        class extends Service {
          connects = 0;
          disconnects = 0;
          totalUnread = 0;
          connectSocket() {
            this.connects++;
          }
          disconnectSocket() {
            this.disconnects++;
          }
        },
      );
      this.owner.register(
        'service:socket',
        class extends Service {
          socket = null;
          setup() {}
          on() {}
          off() {}
          disconnect() {}
        },
      );
      this.owner.register(
        'service:auth',
        class extends Service {
          currentUser = { role: 'agent' };
          logout() {
            return Promise.resolve();
          }
        },
      );
    });

    function makeGated(ctx) {
      const controller = makeController(ctx);
      controller.session.isAuthenticated = true;
      controller.session.whatsappConfigured = true;
      controller.whatsapp.connects = 0;
      controller.whatsapp.disconnects = 0;
      return controller;
    }

    test('connects on route change only when authenticated, configured and role allowed', function (assert) {
      const controller = makeGated(this);

      controller.routeDidChangeHandler();
      assert.strictEqual(controller.whatsapp.connects, 1);
      assert.strictEqual(controller.whatsapp.disconnects, 0);
    });

    test('disconnects when any one gate fails', function (assert) {
      const controller = makeGated(this);

      controller.session.whatsappConfigured = false;
      controller.routeDidChangeHandler();
      assert.strictEqual(controller.whatsapp.connects, 0, 'not configured');

      controller.session.whatsappConfigured = true;
      controller.auth.currentUser = { role: 'super_admin' };
      controller.routeDidChangeHandler();
      assert.strictEqual(controller.whatsapp.connects, 0, 'role denied');

      controller.auth.currentUser = { role: 'agent' };
      controller.session.isAuthenticated = false;
      controller.routeDidChangeHandler();
      assert.strictEqual(controller.whatsapp.connects, 0, 'signed out');
      assert.true(controller.whatsapp.disconnects >= 3);
    });

    test('the constructor applies the same gate', function (assert) {
      this.owner.lookup('service:session').isAuthenticated = true;
      this.owner.lookup('service:session').whatsappConfigured = true;

      const controller = makeController(this);
      assert.strictEqual(controller.whatsapp.connects, 1);
    });

    test('whatsappUnreadCount reads the service total', function (assert) {
      const controller = makeController(this);
      controller.whatsapp.totalUnread = 7;
      assert.strictEqual(controller.whatsappUnreadCount, 7);
    });

    test('confirmLogout disconnects the whatsapp socket', async function (assert) {
      const controller = makeGated(this);

      await controller.confirmLogout();
      assert.true(controller.whatsapp.disconnects >= 1);
    });
  });

  // The topbar switcher is the only way to change the working region.
  module('regions', function (nested) {
    const REGIONS = [
      { code: 'ruh', name: 'Riyadh', countryName: 'Saudi Arabia' },
      { code: 'dxb', name: 'Dubai', countryName: 'United Arab Emirates' },
      { code: 'auh', name: 'Abu Dhabi', countryName: 'United Arab Emirates' },
      { code: 'doh', name: 'Doha', country: 'Qatar' },
      { code: 'nowhere', name: 'Nowhere' },
    ];

    nested.beforeEach(function () {
      this.owner.register(
        'service:auth',
        class extends Service {
          currentUser = { id: 'user-1', companyId: 'company-1', role: 'admin' };
        },
      );
    });

    function withRegions(ctx, regions = REGIONS) {
      const controller = makeController(ctx);
      controller.region.regions = regions;
      return controller;
    }

    test('the switcher needs a second region or the right to manage them', function (assert) {
      const controller = withRegions(this, []);
      assert.false(controller.showRegionSwitcher);
      assert.false(controller.showRegionLabel);

      // The module signs in as an admin, who is confined to their assigned regions.
      controller.region.regions = [REGIONS[0]];
      assert.false(
        controller.showRegionSwitcher,
        'one region and no manage rights leaves nothing to pick',
      );
      assert.true(controller.showRegionLabel, 'the region is still named');

      controller.auth.currentUser = { role: 'company_admin' };
      assert.true(
        controller.showRegionSwitcher,
        'a company admin keeps the picker as the way into region management',
      );
      assert.false(controller.showRegionLabel);

      controller.auth.currentUser = { role: 'agent' };
      assert.false(controller.showRegionSwitcher);
      assert.true(controller.showRegionLabel);

      controller.region.regions = [REGIONS[0], REGIONS[1]];
      assert.true(controller.showRegionSwitcher);
      assert.false(controller.showRegionLabel);
    });

    test('managing regions stops above admin', function (assert) {
      const controller = withRegions(this);
      assert.false(controller.canManageRegions, 'not for an admin');

      controller.auth.currentUser = { role: 'company_admin' };
      assert.true(controller.canManageRegions);

      controller.auth.currentUser = { role: 'super_admin' };
      assert.true(controller.canManageRegions);

      controller.auth.currentUser = { role: 'agent' };
      assert.false(controller.canManageRegions);

      controller.auth.currentUser = null;
      assert.false(
        controller.canManageRegions,
        'and not for a signed-out user',
      );
    });

    test('regions are grouped by country, both levels sorted', function (assert) {
      const controller = withRegions(this);

      assert.deepEqual(
        controller.groupedRegions.map((group) => [
          group.countryName,
          group.regions.map((r) => r.name),
        ]),
        [
          ['Other', ['Nowhere']],
          ['Qatar', ['Doha']],
          ['Saudi Arabia', ['Riyadh']],
          ['United Arab Emirates', ['Abu Dhabi', 'Dubai']],
        ],
      );
    });

    test('unit counts stay null until they load, so no badge shows', function (assert) {
      const controller = withRegions(this);
      controller.regionUnitCounts = null;

      assert.true(
        controller.groupedRegions.every((group) =>
          group.regions.every((r) => r.unitCount === null),
        ),
      );
    });

    test('a region missing from the counts really has none', function (assert) {
      const controller = withRegions(this);
      controller.regionUnitCounts = { dxb: 3 };

      const byCode = Object.fromEntries(
        controller.groupedRegions
          .flatMap((group) => group.regions)
          .map((r) => [r.code, r.unitCount]),
      );
      assert.strictEqual(byCode.dxb, 3);
      assert.strictEqual(byCode.auh, 0, 'a real zero, not a missing badge');
    });
  });

  module('notification click', function (nested) {
    const DUBAI = { code: 'dxb', name: 'Dubai' };
    const RIYADH = { code: 'ruh', name: 'Riyadh' };

    nested.beforeEach(function () {
      const ctx = this;
      this.reads = [];
      this.asked = [];
      this.answer = true;
      this.owner.register(
        'service:auth',
        class extends Service {
          currentUser = { id: 'user-1', companyId: 'company-1', role: 'admin' };
          async fetchJson(path) {
            ctx.reads.push(path);
            return {};
          }
        },
      );
      this.owner.register(
        'service:dialogs',
        class extends Service {
          async confirm({ message }) {
            ctx.asked.push(message);
            return ctx.answer;
          }
        },
      );
      this.owner.register(
        'service:region',
        class extends Service {
          regions = [DUBAI, RIYADH];
          activeRegion = DUBAI;
          get regionCode() {
            return this.activeRegion?.code;
          }
          switchRegion(region) {
            this.activeRegion = region;
          }
        },
      );
    });

    const notification = (fields) => ({ id: 'n-1', isRead: false, ...fields });

    test('another assigned region asks first, then switches and opens the page', async function (assert) {
      const controller = makeController(this);
      await controller.markAsRead(
        notification({ type: 'CHEQUE_DUE', regionCode: 'ruh' }),
      );

      assert.deepEqual(this.asked, [
        'You are leaving Dubai region and going to Riyadh region. Are you sure?',
      ]);
      assert.strictEqual(controller.region.regionCode, 'ruh');
      assert.deepEqual(controller.router.transitions, [['cheques']]);
      assert.deepEqual(this.reads, ['/notifications/n-1/read']);
    });

    test('cancelling leaves the region, the page and the unread state alone', async function (assert) {
      this.answer = false;
      const controller = makeController(this);
      const notif = notification({ type: 'CHEQUE_DUE', regionCode: 'ruh' });
      await controller.markAsRead(notif);

      assert.strictEqual(controller.region.regionCode, 'dxb');
      assert.deepEqual(controller.router.transitions, []);
      assert.deepEqual(this.reads, []);
      assert.false(notif.isRead);
    });

    test('already on the target page, a switch refreshes it', async function (assert) {
      const controller = makeController(this);
      controller.router.currentRouteName = 'leads';
      await controller.markAsRead(
        notification({ type: 'LEAD_ASSIGNED', regionCode: 'ruh' }),
      );

      assert.strictEqual(controller.router.refreshes, 1);
      assert.deepEqual(controller.router.transitions, []);
    });

    test('same region, no region, or an unassigned region opens without asking', async function (assert) {
      const controller = makeController(this);
      for (const regionCode of ['dxb', null, 'mkk']) {
        await controller.markAsRead(
          notification({ type: 'CHEQUE_DUE', regionCode }),
        );
      }

      assert.deepEqual(this.asked, []);
      assert.strictEqual(controller.region.regionCode, 'dxb');
      assert.strictEqual(controller.router.transitions.length, 3);
    });

    test('an access request notification opens the approvals page without asking', async function (assert) {
      const controller = makeController(this);
      await controller.markAsRead(
        notification({
          entityType: 'ContactAccessRequest',
          type: 'CONTACT_ACCESS_REQUESTED',
          regionCode: 'ruh',
        }),
      );

      assert.deepEqual(this.asked, []);
      assert.strictEqual(controller.region.regionCode, 'dxb');
      assert.deepEqual(controller.router.transitions, [['access-requests']]);
    });

    test('a WhatsApp escalation opens the WhatsApp page without asking', async function (assert) {
      const controller = makeController(this);
      await controller.markAsRead(
        notification({
          entityType: 'WhatsappChat',
          type: 'WHATSAPP_ESCALATION',
          regionCode: null,
        }),
      );

      assert.deepEqual(this.asked, []);
      assert.deepEqual(controller.router.transitions, [['whatsapp']]);
    });

    test('a failed AI key opens the AI key tab for a company admin', async function (assert) {
      const controller = makeController(this);
      controller.auth.currentUser.role = 'company_admin';
      await controller.markAsRead(notification({ type: 'AI_KEY_FAILED' }));

      assert.deepEqual(this.asked, []);
      assert.deepEqual(controller.router.transitions, [
        ['company', { queryParams: { tab: 'ai-key' } }],
      ]);
    });

    test('a failed AI key opens the Company page without the tab for a regional admin', async function (assert) {
      const controller = makeController(this);
      await controller.markAsRead(notification({ type: 'AI_KEY_FAILED' }));

      assert.deepEqual(this.asked, []);
      assert.deepEqual(controller.router.transitions, [['company']]);
    });

    test('an access decision notification opens My requests on the contacts page', async function (assert) {
      const controller = makeController(this);
      await controller.markAsRead(
        notification({
          entityType: 'ContactAccessRequest',
          type: 'CONTACT_ACCESS_DECIDED',
          regionCode: 'ruh',
        }),
      );

      assert.deepEqual(this.asked, []);
      assert.deepEqual(controller.router.transitions, [
        ['contacts.index', { queryParams: { tab: 'requests' } }],
      ]);
    });
  });

  module('sidebar helpers', function () {
    test('isNavCurrent asks the router whether the route is active', function (assert) {
      const controller = makeController(this);
      const asked = [];
      controller.router.isActive = (route) => {
        asked.push(route);
        return route === 'leads';
      };

      assert.true(controller.isNavCurrent('leads'));
      assert.false(controller.isNavCurrent('contacts'));
      assert.deepEqual(asked, ['leads', 'contacts']);
    });

    test('isGroupOpen is true for the expanded group and for the current route group', function (assert) {
      const controller = makeController(this);
      controller.router.currentRouteName = 'cheques';
      controller.expandedGroup = null;

      assert.true(controller.isGroupOpen('finance'), 'route group');
      assert.false(controller.isGroupOpen('crm'));

      controller.expandedGroup = 'crm';
      assert.true(controller.isGroupOpen('crm'), 'expanded group');
      assert.true(controller.isGroupOpen('finance'), 'route group stays open');
    });
  });

  module('topbar menus', function (nested) {
    nested.beforeEach(function () {
      const ctx = this;
      this.reads = [];
      this.respond = () => ({});
      this.owner.register(
        'service:auth',
        class extends Service {
          currentUser = { id: 'user-1', companyId: 'company-1', role: 'admin' };
          async fetchJson(path) {
            ctx.reads.push(path);
            return ctx.respond(path);
          }
        },
      );
    });

    test('loadNotifications reads the first page into the menu', async function (assert) {
      const controller = makeController(this);
      this.respond = () => ({ data: { data: [{ id: 'n-1' }] } });

      await controller.loadNotifications();

      assert.deepEqual(this.reads, ['/notifications?page=1&limit=10']);
      assert.deepEqual(controller.notifications, [{ id: 'n-1' }]);
    });

    test('loadNotifications empties the menu when the request fails', async function (assert) {
      const controller = makeController(this);
      controller.notifications = [{ id: 'stale' }];
      this.respond = () => {
        throw new Error('offline');
      };
      const originalError = console.error;
      console.error = () => {};
      try {
        await controller.loadNotifications();
      } finally {
        console.error = originalError;
      }

      assert.deepEqual(controller.notifications, []);
    });

    test('loadRegionMenu loads unit counts once per company and user', async function (assert) {
      const controller = makeController(this);
      this.respond = () => ({ data: { dxb: 2 } });

      await controller.loadRegionUnitCounts();
      assert.deepEqual(controller.regionUnitCounts, { dxb: 2 });
      this.reads.length = 0;

      controller.loadRegionMenu();
      assert.deepEqual(this.reads, [], 'same context does not reload');
      assert.deepEqual(controller.regionUnitCounts, { dxb: 2 });
    });

    test('loadRegionMenu clears old counts before loading for a new context', function (assert) {
      const controller = makeController(this);
      controller.regionUnitCounts = { dxb: 9 };
      controller.regionUnitCountsKey = 'other-company:user-1';

      controller.loadRegionMenu();

      assert.strictEqual(controller.regionUnitCounts, null);
      assert.deepEqual(this.reads, ['/properties/units/count-by-region']);
    });
  });

  test('the Access Requests page lights up the People group', function (assert) {
    const controller = makeController(this);
    controller.router.currentRouteName = 'access-requests';

    assert.strictEqual(controller.activeGroup, 'crm');
  });
});
