import AuthenticatedRoute from './authenticated';
import { service } from '@ember/service';
import { safeJson } from '../utils/safe-json';
import { parseAiUsage } from '../utils/ai-usage';

export default class CompanyRoute extends AuthenticatedRoute {
  @service auth;
  @service region;
  @service whatsapp;
  @service aiProvider;

  async model() {
    if (this.auth.currentUser?.role === 'super_admin') return null;
    const companyId = this.auth.currentUser?.companyId;
    if (!companyId) return null;

    const isCompanyAdmin = this.auth.currentUser?.role === 'company_admin';

    const [
      companyResult,
      regionsResponse,
      storageUsage,
      aiSettings,
      billingResult,
      billingHistoryResult,
      aiKey,
    ] = await Promise.all([
      this.auth.fetchJson(`/companies/${companyId}`),
      fetch(`${this.auth.apiBase}/companies/regions`)
        .then((r) => r.json())
        .catch(() => ({ data: [] })),
      safeJson(this.auth, `/companies/${companyId}/storage-usage`, 'COMPANY'),
      isCompanyAdmin
        ? Promise.all([
            this.whatsapp.getSettings().catch(() => null),
            this.whatsapp.getAi().catch(() => null),
            safeJson(this.auth, '/whatsapp/ai/credits', 'COMPANY'),
          ])
        : Promise.resolve(null),
      isCompanyAdmin
        ? safeJson(this.auth, '/billing/subscription', 'COMPANY')
        : Promise.resolve(null),
      isCompanyAdmin
        ? safeJson(this.auth, '/billing/history?page=1&limit=50', 'COMPANY')
        : Promise.resolve(null),
      isCompanyAdmin
        ? this.aiProvider.get().then(
            (config) => ({ config, failed: false }),
            () => ({ config: null, failed: true }),
          )
        : Promise.resolve({ config: null, failed: false }),
    ]);

    const company = companyResult.data || null;
    const regionsData = regionsResponse.data || regionsResponse || {};
    const regions = regionsData.flat || regionsData || [];
    const groupedRegions = regionsData.grouped || [];

    let ai = { aiPrompt: null, creditAgents: [], ...parseAiUsage(null) };
    if (aiSettings) {
      const [settings, aiData, creditsData] = aiSettings;
      const credits = creditsData?.data ?? creditsData;
      ai = {
        aiPrompt: settings?.data?.aiPrompt ?? settings?.aiPrompt ?? null,
        creditAgents: credits?.agents ?? [],
        ...parseAiUsage(aiData),
      };
    }

    return {
      company,
      regions,
      groupedRegions,
      storageUsage,
      ai,
      billing: billingResult,
      billingHistory: billingHistoryResult,
      aiKeyConfig: aiKey.config,
      aiKeyLoadFailed: aiKey.failed,
    };
  }

  // Transient state is cleared by the controller's own routeWillChange listener, not here.
  setupController(controller, model) {
    super.setupController(controller, model);
    // Controller is a singleton: a null company must clear the form, not keep the previous one's.
    const c = model?.company;
    controller.formName = c?.name || '';
    controller.formActiveRegions = c?.activeRegions || [];
    controller.formDefaultRegionCode = c?.defaultRegionCode || null;
    controller.storageUsage = model?.storageUsage?.data ?? null;
    controller.billing = model?.billing?.data ?? null;
    const history = model?.billingHistory?.data ?? null;
    controller.billingHistory = history?.data ?? [];
    controller.billingHistoryTotal = history?.total ?? 0;
    controller.billingHistoryPage = history?.page ?? 1;
    controller.billingHistoryLimit = history?.limit ?? 50;
    controller.activeTab = 'general';
    controller.aiPrompt = model?.ai?.aiPrompt ?? '';
    controller.creditsLimit = model?.ai?.creditsLimit ?? null;
    controller.creditsUsed = model?.ai?.creditsUsed ?? null;
    controller.creditsResetsAt = model?.ai?.creditsResetsAt ?? null;
    controller.creditAgents = model?.ai?.creditAgents ?? [];
    controller.byok = model?.ai?.byok ?? false;
    controller.aiKeyConfigured = model?.ai?.keyConfigured ?? false;
    controller.aiKeyStatus = model?.ai?.keyStatus ?? null;
    controller.aiKeyConfig = model?.aiKeyConfig ?? null;
    controller.aiKeyLoadFailed = model?.aiKeyLoadFailed === true;
    controller.aiSuccessMsg = '';
    controller.aiErrorMsg = '';
  }
}
