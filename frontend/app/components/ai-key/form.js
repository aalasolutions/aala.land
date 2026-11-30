import Component from '@glimmer/component';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';
import { PROVIDERS, fixedErrorMessage } from 'land/services/ai-provider';

const TEST_FAILED =
  'Could not load models for this key. Check the key and try again.';
const SAVE_FAILED = 'Could not save the key. Please try again.';

function tokenCount(value) {
  return Number(value).toLocaleString('en-US');
}

export default class AiKeyFormComponent extends Component {
  @service aiProvider;

  providerOptions = PROVIDERS;

  @tracked provider = this.args.config?.provider ?? '';
  @tracked apiKey = '';
  @tracked models = [];
  @tracked model = '';
  @tracked isTesting = false;
  @tracked isSaving = false;
  @tracked errorMsg = '';
  @tracked successMsg = '';

  get storedProvider() {
    return this.args.config?.keyLast4 ? this.args.config.provider : null;
  }

  // A typed key is required unless the stored key belongs to the chosen provider.
  get needsKey() {
    return !this.storedProvider || this.storedProvider !== this.provider;
  }

  get canTest() {
    if (!this.provider || this.isTesting || this.isSaving) return false;
    return !this.needsKey || this.apiKey.trim().length > 0;
  }

  get canSave() {
    return this.canTest && Boolean(this.model) && !this.isTesting;
  }

  get modelOptions() {
    return this.models.map((m) => ({ value: m.id, label: m.name }));
  }

  get hasModels() {
    return this.models.length > 0;
  }

  get keyHint() {
    return this.storedProvider
      ? 'Leave empty to keep the stored key. A new provider needs a new key.'
      : 'The key is encrypted and never shown again.';
  }

  get modelHint() {
    const picked = this.models.find((m) => m.id === this.model);
    if (!picked) return null;
    const parts = [];
    if (picked.maxInputTokens) {
      parts.push(`input up to ${tokenCount(picked.maxInputTokens)} tokens`);
    }
    if (picked.maxOutputTokens) {
      parts.push(`output up to ${tokenCount(picked.maxOutputTokens)} tokens`);
    }
    if (!parts.length) return null;
    const text = parts.join(', ');
    return text.charAt(0).toUpperCase() + text.slice(1) + '.';
  }

  resetModels() {
    this.models = [];
    this.model = '';
    this.errorMsg = '';
    this.successMsg = '';
  }

  @action setProvider(value) {
    this.provider = value;
    this.resetModels();
  }

  @action setApiKey(value) {
    this.apiKey = value;
    this.resetModels();
  }

  @action setModel(value) {
    this.model = value;
    this.successMsg = '';
  }

  @action async testKey() {
    if (!this.canTest) return;
    const provider = this.provider;
    const rawKey = this.apiKey;
    this.isTesting = true;
    this.resetModels();
    try {
      const key = rawKey.trim() || undefined;
      const models = await this.aiProvider.listModels(provider, key);
      // A result for a provider or key no longer in the form is dropped.
      if (this.provider !== provider || this.apiKey !== rawKey) return;
      this.models = models;
      if (!models.length) {
        this.errorMsg = 'This key has no models that can be used for chat.';
        return;
      }
      const stored = this.args.config?.model;
      const keep = !key && models.some((m) => m.id === stored);
      this.model = keep ? stored : '';
    } catch (error) {
      if (this.provider !== provider || this.apiKey !== rawKey) return;
      this.errorMsg = fixedErrorMessage(error, TEST_FAILED);
    } finally {
      this.isTesting = false;
    }
  }

  @action async save(event) {
    event?.preventDefault();
    if (!this.canSave || this.isSaving) return;
    this.isSaving = true;
    this.errorMsg = '';
    this.successMsg = '';
    try {
      const key = this.apiKey.trim() || undefined;
      const config = await this.aiProvider.save(this.provider, this.model, key);
      this.apiKey = '';
      this.models = [];
      this.model = '';
      this.successMsg = 'Key saved.';
      this.args.onSaved?.(config);
    } catch (error) {
      this.errorMsg = fixedErrorMessage(error, SAVE_FAILED);
    } finally {
      this.isSaving = false;
    }
  }
}
