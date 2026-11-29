import Controller from '@ember/controller';
import { service } from '@ember/service';
import { action } from '@ember/object';
import { tracked } from '@glimmer/tracking';
import { cancelDebounce, debounceTask, runTask } from 'ember-lifeline';
import {
  isAdminRole,
  getVisibleGroups,
  canAccessWhatsapp,
  canManageRegions,
} from '../utils/roles';

// Where a bell click lands; regional pages list only the topbar region.
function notificationTarget({ entityType, type }, isCompanyAdmin) {
  if (entityType === 'ContactAccessRequest') {
    return type === 'CONTACT_ACCESS_REQUESTED'
      ? { route: 'access-requests', regional: false }
      : {
          route: 'contacts.index',
          queryParams: { tab: 'requests' },
          regional: false,
        };
  }
  if (type === 'WHATSAPP_ESCALATION') {
    return { route: 'whatsapp', regional: false };
  }
  if (type === 'AI_KEY_FAILED') {
    // Only a company admin can open the AI key tab.
    return isCompanyAdmin
      ? { route: 'company', queryParams: { tab: 'ai-key' }, regional: false }
      : { route: 'company', regional: false };
  }
  if (entityType === 'lead' || type.includes('LEAD')) {
    return { route: 'leads', regional: true };
  }
  if (entityType === 'cheque' || type.includes('CHEQUE')) {
    return { route: 'cheques', regional: true };
  }
  if (entityType === 'lease') return { route: 'leases', regional: true };
  if (type === 'MAINTENANCE_UPDATE') {
    return { route: 'maintenance', regional: true };
  }
  return null;
}

export default class ApplicationController extends Controller {
  @service session;
  @service auth;
  @service router;
  @service region;
  @service accessRequests;
  @service socket;
  @service whatsapp;
  @service uiSettings;
  @service dialogs;

  // Onboarding renders bare: no sidebar or topbar leading into features.
  get showAppShell() {
    return this.session.isAuthenticated && !this.session.needsOnboarding;
  }

  get isCompanyAdmin() {
    return this.auth.currentUser?.role === 'company_admin';
  }

  get isSuperAdmin() {
    return this.auth.currentUser?.role === 'super_admin';
  }

  get isAdmin() {
    return isAdminRole(this.auth.currentUser?.role);
  }

  get sidebarGroups() {
    return getVisibleGroups(this.auth.currentUser?.role);
  }

  get sidebarCollapsed() {
    return this.uiSettings.sidebarCollapsed;
  }

  // Icon-rail collapse only applies above the breakpoint; below it sidebar is an overlay.
  get desktopCollapsed() {
    return this.sidebarCollapsed && !this.isNarrow;
  }

  // Disabled until WhatsApp env vars are confirmed; page, sidebar, and redirect all share this flag.
  get whatsappDisabled() {
    return !this.session.whatsappConfigured;
  }

  // The collapsed rail shows labels itself; data-tooltip only explains the disabled link.
  get whatsappTooltip() {
    return this.whatsappDisabled
      ? 'WhatsApp is not configured. Check system variables or contact your admin.'
      : null;
  }

  get whatsappUnreadCount() {
    return this.whatsapp.totalUnread;
  }

  get pendingAccessCount() {
    return this.sidebarGroups.accessRequests
      ? this.accessRequests.pendingCount
      : 0;
  }

  loadPendingAccessCount() {
    if (this.sidebarGroups.accessRequests) {
      this.accessRequests.loadPendingCount();
    }
  }

  // True when the sidebar is visually a rail (drives the toggle button caret).
  get sidebarRailed() {
    return this.isNarrow ? !this.sidebarMobileOpen : this.sidebarCollapsed;
  }

  @tracked unreadCount = 0;
  @tracked notifications = [];
  @tracked expandedGroup = null;
  @tracked sidebarMobileOpen = false;
  @tracked isNarrow = false;
  @tracked regionUnitCounts = null;
  regionUnitCountsKey = null;
  notificationHandler = null;
  socketConnectHandler = null;
  routeDidChangeHandler = null;
  sidebarMedia = null;
  sidebarMediaHandler = null;

  @tracked searchQuery = '';
  @tracked searchResults = null;
  @tracked showSearchDropdown = false;
  @tracked isSearching = false;
  @tracked searchError = false;
  @tracked activeSearchIndex = -1;

  // Manage rights alone are not enough: with no assigned region the picker has nothing to offer.
  get showRegionSwitcher() {
    const count = this.region.regions.length;
    return count > 1 || (count > 0 && this.canManageRegions);
  }

  // One assigned region and no manage rights: name the region instead of offering a picker.
  get showRegionLabel() {
    return !this.showRegionSwitcher && this.region.regions.length > 0;
  }

  get canManageRegions() {
    return canManageRegions(this.auth.currentUser?.role);
  }

  get groupedRegions() {
    const counts = this.regionUnitCounts;
    const groups = new Map();
    for (const r of this.region.regions) {
      const countryName = r.countryName || r.country || 'Other';
      if (!groups.has(countryName)) groups.set(countryName, []);
      // null until fetch succeeds, distinguishing loading/failed (no badge) from a real 0.
      groups
        .get(countryName)
        .push({ ...r, unitCount: counts ? (counts[r.code] ?? 0) : null });
    }
    return [...groups.entries()]
      .map(([countryName, regions]) => ({
        countryName,
        regions: regions.slice().sort((a, b) => a.name.localeCompare(b.name)),
      }))
      .sort((a, b) => a.countryName.localeCompare(b.countryName));
  }

  // Company-scoped counts; impersonation swaps company without reload, so cache keys on user.
  get regionContextKey() {
    const user = this.auth.currentUser;
    if (!user) return null;
    return `${user.companyId ?? 'none'}:${user.id}`;
  }

  @action
  async loadRegionUnitCounts() {
    const key = this.regionContextKey;
    try {
      const json = await this.auth.fetchJson('/properties/units/count-by-region');
      // Discard a response that landed after the context changed.
      if (key !== this.regionContextKey) return;
      this.regionUnitCounts = json.data ?? {};
      this.regionUnitCountsKey = key;
    } catch {
      // Stay null so a failure renders no badge and the next open retries.
      this.regionUnitCounts = null;
      this.regionUnitCountsKey = null;
    }
  }

  routeGroupMap = {
    properties: 'properties',
    'properties.index': 'properties',
    'properties.detail': 'properties',
    leases: 'properties',
    documents: 'documents',
    leads: 'crm',
    contacts: 'crm',
    'access-requests': 'crm',
    financials: 'finance',
    cheques: 'finance',
    commissions: 'finance',
    maintenance: 'operations',
    vendors: 'operations',
    team: 'admin',
    audit: 'admin',
    history: 'admin',
    'admin.overview': 'admin',
    'admin.companies': 'admin',
    'admin.companies.index': 'admin',
    'admin.companies.company': 'admin',
    'admin.marketers': 'admin',
    'admin.system': 'admin',
  };

  get activeGroup() {
    const route = this.router.currentRouteName;
    if (!route) return null;
    const base = route.split('.')[0];
    return this.routeGroupMap[route] ?? this.routeGroupMap[base] ?? null;
  }

  // Template helpers: the kit marks the current link with aria-current, which LinkTo does not set.
  isNavCurrent = (route) => this.router.isActive(route);

  isGroupOpen = (group) =>
    this.expandedGroup === group || this.activeGroup === group;

  get searchResultsList() {
    if (!this.searchResults) {
      return [];
    }

    return [
      ...(this.searchResults.properties || []),
      ...(this.searchResults.agents || []),
    ];
  }

  get activeSearchResultId() {
    return this.activeSearchIndex >= 0
      ? `search-result-item-${this.activeSearchIndex}`
      : undefined;
  }

  scrollActiveSearchResultIntoView() {
    if (!this.activeSearchResultId) {
      return;
    }

    runTask(
      this,
      () => {
        const activeElement = document.getElementById(
          this.activeSearchResultId,
        );
        if (activeElement) {
          activeElement.scrollIntoView({
            block: 'nearest',
            behavior: 'smooth',
          });
        }
      },
      0,
    );
  }

  constructor() {
    super(...arguments);
    this.routeDidChangeHandler = (transition) => {
      this.expandedGroup = this.activeGroup;
      this.sidebarMobileOpen = false;

      // The shell scroller persists across routes; query-param-only changes keep their scroll.
      if (transition?.to?.name !== transition?.from?.name) {
        const scroller = document.querySelector('.content-area');
        if (scroller) scroller.scrollTop = 0;
      }

      if (this.session.isAuthenticated) {
        this.setupSocket();
      } else {
        this.teardownSocket();
      }
      this.syncWhatsappSocket();
    };

    this.router.on('routeDidChange', this.routeDidChangeHandler);

    // Must mirror _shell.scss media-down(md) breakpoint or backdrop opens over desktop layout.
    if (typeof window !== 'undefined' && window.matchMedia) {
      this.sidebarMedia = window.matchMedia('(max-width: 767.98px)');
      this.isNarrow = this.sidebarMedia.matches;
      this.sidebarMediaHandler = (e) => {
        this.isNarrow = e.matches;
        // Leaving mobile: drop the overlay so desktop state stays clean.
        if (!e.matches) this.sidebarMobileOpen = false;
      };
      this.sidebarMedia.addEventListener('change', this.sidebarMediaHandler);
    }

    if (this.session.isAuthenticated) {
      this.setupSocket();
    } else {
      this.teardownSocket();
    }
    this.syncWhatsappSocket();
  }

  // Same gates as routes/whatsapp.js.
  syncWhatsappSocket() {
    if (
      this.session.isAuthenticated &&
      this.session.whatsappConfigured &&
      canAccessWhatsapp(this.auth.currentUser?.role)
    ) {
      this.whatsapp.connectSocket();
    } else {
      this.whatsapp.disconnectSocket();
    }
  }

  // The summary click arrives here; the native details toggle is cancelled because isGroupOpen owns the state.
  @action
  toggleGroup(group, firstRoute, event) {
    event?.preventDefault();
    const isExpanding = this.expandedGroup !== group;
    this.expandedGroup = isExpanding ? group : null;
    if (isExpanding && firstRoute) {
      this.router.transitionTo(firstRoute);
    }
  }

  @action
  toggleSidebar() {
    // Below the breakpoint the toggle drives the overlay; above it, the rail.
    if (this.isNarrow) {
      this.sidebarMobileOpen = !this.sidebarMobileOpen;
      return;
    }
    this.uiSettings.update('sidebarCollapsed', !this.sidebarCollapsed);
    if (this.sidebarCollapsed) {
      this.expandedGroup = null;
    }
  }

  @action
  closeMobileSidebar() {
    this.sidebarMobileOpen = false;
  }

  setupSocket() {
    if (
      !this.session.isAuthenticated ||
      this.notificationHandler ||
      this.socketConnectHandler
    )
      return;

    this.notificationHandler = (notification) => {
      this.unreadCount++;
      this.loadPendingAccessCount();
      this.notifications = [notification, ...this.notifications].slice(0, 10);
    };

    this.socket.setup();
    this.socket.on('newNotification', this.notificationHandler);

    this.socketConnectHandler = () => {
      this.loadUnreadCount();
      this.loadPendingAccessCount();
    };
    this.socket.on('connect', this.socketConnectHandler);
    if (this.socket.socket?.connected) {
      this.loadUnreadCount();
      this.loadPendingAccessCount();
    }
  }

  teardownSocket() {
    if (this.notificationHandler) {
      this.socket.off('newNotification', this.notificationHandler);
      this.notificationHandler = null;
    }
    if (this.socketConnectHandler) {
      this.socket.off('connect', this.socketConnectHandler);
      this.socketConnectHandler = null;
    }

    this.socket.disconnect();
    this.whatsapp.disconnectSocket();

    this.notifications = [];
    this.unreadCount = 0;
    this.regionUnitCounts = null;
    this.regionUnitCountsKey = null;
  }

  willDestroy() {
    this.teardownSocket();
    if (this.routeDidChangeHandler) {
      this.router.off('routeDidChange', this.routeDidChangeHandler);
      this.routeDidChangeHandler = null;
    }
    if (this.sidebarMedia && this.sidebarMediaHandler) {
      this.sidebarMedia.removeEventListener('change', this.sidebarMediaHandler);
      this.sidebarMediaHandler = null;
    }

    super.willDestroy(...arguments);
  }

  async loadUnreadCount() {
    if (!this.session.isAuthenticated) return;
    try {
      const result = await this.auth.fetchJson('/notifications/unread-count');
      this.unreadCount = result.data?.count ?? 0;
    } catch (e) {
      console.error('[APP-CTRL] Failed to load unread count:', e.message);
    }
  }

  @action
  async loadNotifications() {
    try {
      const result = await this.auth.fetchJson(
        '/notifications?page=1&limit=10',
      );
      this.notifications = result.data?.data ?? [];
    } catch (e) {
      console.error('[APP-CTRL] Failed to load notifications:', e.message);
      this.notifications = [];
    }
  }

  @action
  async markAsRead(notification) {
    const target = notificationTarget(notification, this.isCompanyAdmin);
    const region = target?.regional ? this.regionToEnter(notification) : null;
    if (region && !(await this.confirmRegionSwitch(region))) return;

    try {
      await this.auth.fetchJson(`/notifications/${notification.id}/read`, {
        method: 'PATCH',
      });
      notification.isRead = true;
      this.unreadCount = Math.max(0, this.unreadCount - 1);
      this.notifications = [...this.notifications];

      this.openNotificationTarget(target, region);
    } catch (e) {
      console.error(
        '[APP-CTRL] Failed to mark notification as read:',
        e.message,
      );
    }
  }

  // An assigned region other than the active one; otherwise the page opens as is.
  regionToEnter(notification) {
    const code = notification.regionCode;
    if (!code || code === this.region.regionCode) return null;
    return this.region.regions.find((r) => r.code === code) ?? null;
  }

  async confirmRegionSwitch(region) {
    try {
      return await this.dialogs.confirm({
        title: 'Switch region?',
        message: `You are leaving ${this.region.activeRegion?.name} region and going to ${region.name} region. Are you sure?`,
        confirmText: `Go to ${region.name}`,
      });
    } catch {
      // Another dialog is already open; this click is dropped.
      return false;
    }
  }

  openNotificationTarget(target, region) {
    if (!target) return;
    if (region) this.region.switchRegion(region);
    if (region && this.router.currentRouteName === target.route) {
      this.router.refresh();
    } else if (target.queryParams) {
      this.router.transitionTo(target.route, {
        queryParams: target.queryParams,
      });
    } else {
      this.router.transitionTo(target.route);
    }
  }

  @action
  async markAllRead() {
    try {
      await this.auth.fetchJson('/notifications/read-all', { method: 'PATCH' });
      this.unreadCount = 0;
      this.notifications = this.notifications.map((n) => ({
        ...n,
        isRead: true,
      }));
    } catch (e) {
      console.error(
        '[APP-CTRL] Failed to mark all notifications as read:',
        e.message,
      );
    }
  }

  @tracked showLogoutModal = false;
  @tracked userMenuOpen = false;

  @action
  setUserMenuOpen(open) {
    this.userMenuOpen = open;
  }

  @action
  closeUserMenu() {
    this.userMenuOpen = false;
  }

  @action
  loadRegionMenu() {
    if (this.regionUnitCountsKey !== this.regionContextKey) {
      // Cleared first so a company switch shows no badge instead of the old company's counts.
      this.regionUnitCounts = null;
      this.loadRegionUnitCounts();
    }
  }

  @action
  selectRegion(selectedRegion) {
    this.region.switchRegion(selectedRegion);

    const currentRoute = this.router.currentRouteName;
    const params = this.router.currentRoute?.params || {};
    const hasDynamicSegment = Object.keys(params).length > 0;

    if (hasDynamicSegment) {
      const parentRoute =
        currentRoute.split('.').slice(0, -1).join('.') || 'dashboard';
      this.router.transitionTo(parentRoute);
    } else {
      this.router.refresh();
    }
  }

  @action
  onSearchInput(e) {
    this.searchQuery = e.target.value;
    this.activeSearchIndex = -1;

    if (this.searchQuery.length < 2) {
      cancelDebounce(this, 'performSearch');
      this.showSearchDropdown = false;
      this.searchResults = null;
      this.searchError = false;
      this.isSearching = false;
      return;
    }

    debounceTask(this, 'performSearch', 300);
  }

  async performSearch() {
    const queryAtTimeOfRequest = this.searchQuery;
    this.isSearching = true;
    this.showSearchDropdown = true;
    this.searchError = false;
    try {
      const result = await this.auth.fetchJson(
        `/search?q=${encodeURIComponent(queryAtTimeOfRequest)}`,
      );
      if (queryAtTimeOfRequest === this.searchQuery) {
        this.searchResults = result?.data ?? result;
        this.activeSearchIndex = -1;
      }
    } catch {
      if (queryAtTimeOfRequest === this.searchQuery) {
        this.searchError = true;
        this.searchResults = null;
        this.activeSearchIndex = -1;
      }
    } finally {
      if (queryAtTimeOfRequest === this.searchQuery) {
        this.isSearching = false;
      }
    }
  }

  @action
  onSearchKeydown(e) {
    if (e.key === 'Escape') {
      this.closeSearch();
      return;
    }

    const results = this.searchResultsList;
    if (!this.showSearchDropdown || !results.length) {
      return;
    }

    switch (e.key) {
      case 'ArrowDown':
        e.preventDefault();
        this.activeSearchIndex = Math.min(
          this.activeSearchIndex + 1,
          results.length - 1,
        );
        this.scrollActiveSearchResultIntoView();
        break;
      case 'ArrowUp':
        e.preventDefault();
        this.activeSearchIndex = Math.max(this.activeSearchIndex - 1, 0);
        this.scrollActiveSearchResultIntoView();
        break;
      case 'Enter':
        if (this.activeSearchIndex >= 0) {
          e.preventDefault();
          this.onSearchSelect(results[this.activeSearchIndex]);
        }
        break;
    }
  }

  @action
  closeSearch() {
    this.showSearchDropdown = false;
    this.searchQuery = '';
    this.searchResults = null;
    this.searchError = false;
    this.isSearching = false;
    this.activeSearchIndex = -1;
    cancelDebounce(this, 'performSearch');
  }

  @action
  onSearchSelect(result) {
    this.activeSearchIndex = -1;
    this.closeSearch();
    if (result.type === 'city') {
      this.router.transitionTo('properties');
    } else if (result.type === 'locality') {
      this.router.transitionTo('properties.detail', result.id);
    } else if (result.type === 'asset') {
      this.router.transitionTo('properties.detail', result.id);
    } else if (result.type === 'agent') {
      this.router.transitionTo('team');
    }
  }

  @action
  logout() {
    this.showLogoutModal = true;
  }

  @action
  closeLogoutModal() {
    this.showLogoutModal = false;
  }

  @action
  async confirmLogout() {
    this.showLogoutModal = false;
    await this.auth.logout();
    this.teardownSocket();
    this.router.transitionTo('login');
  }

  @action
  async exitImpersonation() {
    await this.auth.exitImpersonation();
  }
}
