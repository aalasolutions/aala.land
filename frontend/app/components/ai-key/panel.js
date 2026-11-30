import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';
import { canUseByok, tierSentence } from 'land/utils/feature-gate';
import { fixedErrorMessage, providerLabel } from 'land/services/ai-provider';
import { formatShortDateTime } from 'land/utils/local-date';

const STATUS_MESSAGES = {
  valid: 'The key is working.',
  invalid_key:
    'The provider rejected this key. The AI stays silent until you save a working key.',
  model_unavailable:
    'This model is no longer available. The AI stays silent until you pick another model.',
  quota_exhausted:
    'The account this key belongs to has run out of quota. The AI resumes on its own once that account has quota again.',
};

export default class AiKeyPanelComponent extends Component {
  @service aiProvider;
  @service region;

  // Undefined means nothing changed on this page yet, so the route's config stands.
  @tracked saved = undefined;
  @tracked isBusy = false;
  @tracked showRemoveConfirm = false;
  @tracked errorMsg = '';

  lockedSentence = tierSentence('byok');

  get config() {
    return this.saved !== undefined ? this.saved : (this.args.config ?? null);
  }

  // A failed load is not an empty one; once the panel saves, its own state stands.
  get loadFailed() {
    return this.saved === undefined && this.args.loadFailed === true;
  }

  get hasKey() {
    return Boolean(this.config?.keyLast4);
  }

  get isLocked() {
    return !canUseByok(this.args.tier);
  }

  get isEnabled() {
    return Boolean(this.config?.enabled);
  }

  get providerName() {
    return providerLabel(this.config?.provider);
  }

  get maskedKey() {
    return `••••${this.config?.keyLast4 ?? ''}`;
  }

  get statusMessage() {
    return STATUS_MESSAGES[this.config?.status] ?? null;
  }

  get statusClass() {
    return this.config?.status === 'valid' ? 'text-success' : 'text-danger';
  }

  get checkedLabel() {
    const zone = this.region.activeRegion?.timezone;
    return formatShortDateTime(this.config?.checkedAt, {
      timeZone: zone,
      todayZone: zone,
    });
  }

  setConfig(config) {
    this.saved = config;
    this.args.onChange?.(config);
  }

  @action handleSaved(config) {
    this.errorMsg = '';
    this.setConfig(config);
  }

  @action async toggle() {
    if (this.isBusy) return;
    this.isBusy = true;
    this.errorMsg = '';
    try {
      this.setConfig(await this.aiProvider.toggle(!this.isEnabled));
    } catch (error) {
      this.errorMsg = fixedErrorMessage(
        error,
        this.isEnabled
          ? 'Could not turn off the key. Please try again.'
          : 'Could not turn on the key. Please try again.',
      );
    } finally {
      this.isBusy = false;
    }
  }

  @action openRemoveConfirm() {
    this.showRemoveConfirm = true;
  }

  @action closeRemoveConfirm() {
    if (this.isBusy) return;
    this.showRemoveConfirm = false;
  }

  @action async confirmRemove() {
    if (this.isBusy) return;
    this.isBusy = true;
    this.errorMsg = '';
    try {
      await this.aiProvider.remove();
      this.showRemoveConfirm = false;
      this.setConfig(null);
    } catch (error) {
      this.showRemoveConfirm = false;
      this.errorMsg = fixedErrorMessage(
        error,
        'Could not remove the key. Please try again.',
      );
    } finally {
      this.isBusy = false;
    }
  }
}
