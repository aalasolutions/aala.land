import Controller from '@ember/controller';
import { tracked } from '@glimmer/tracking';
import { action } from '@ember/object';
import { service } from '@ember/service';

export default class ProfileController extends Controller {
  @service auth;
  @service notifications;
  @service router;
  @service googleAuth;

  @tracked formName = '';
  @tracked formCurrentPassword = '';
  @tracked formPassword = '';
  @tracked isSaving = false;
  @tracked isLinkingGoogle = false;
  @tracked errorMsg = '';
  @tracked fieldErrors = {};

  get user() {
    return this.model;
  }

  get isGoogleLinked() {
    return Boolean(this.user?.googleId);
  }

  @action setField(fieldName, e) {
    this[fieldName] = e.target.value;
  }

  // Woven::Input calls onInput as (value, event), not with a raw DOM event.
  @action setFieldValue(fieldName, value) {
    this[fieldName] = value;
    if (fieldName in this.fieldErrors) {
      const errors = { ...this.fieldErrors };
      delete errors[fieldName];
      this.fieldErrors = errors;
    }
  }

  @action async saveProfile(event) {
    event.preventDefault();
    if (this.isSaving) return;
    const name = this.formName || this.user.name;
    const errors = {};
    if (!name?.trim()) errors.formName = 'Enter a name';
    if (this.formPassword) {
      if (this.formPassword.length < 8) {
        errors.formPassword = 'Use at least 8 characters';
      }
      if (!this.formCurrentPassword) {
        errors.formCurrentPassword = 'Enter your current password';
      }
    }
    this.fieldErrors = errors;
    if (Object.keys(errors).length > 0) return;
    this.isSaving = true;
    this.errorMsg = '';
    let passwordChanged = false;

    try {
      if (this.formPassword) {
        await this.auth.changePassword({
          currentPassword: this.formCurrentPassword,
          newPassword: this.formPassword,
        });
        passwordChanged = true;
        this.formCurrentPassword = '';
        this.formPassword = '';
      }

      await this.auth.fetchJson('/users/me', {
        method: 'PATCH',
        body: JSON.stringify({ name }),
      });

      this.notifications.success('Profile updated');
      this.router.refresh('profile');
    } catch (e) {
      this.errorMsg = passwordChanged
        ? `Password changed, but the name was not saved: ${e.message}`
        : e.message;
    } finally {
      this.isSaving = false;
    }
  }

  @action
  async renderGoogleLinkButton(element) {
    if (this.isGoogleLinked) return;

    if (window.google?.accounts?.id) {
      window.google.accounts.id.cancel();
    }

    try {
      await this.googleAuth.renderButton(element, (idToken) =>
        this.linkGoogleAccount(idToken),
      );
    } catch (err) {
      if (!this.errorMsg) {
        this.errorMsg = err.message || 'Failed to load Google button';
      }
    }
  }

  async linkGoogleAccount(idToken) {
    if (this.isLinkingGoogle) return;

    this.isLinkingGoogle = true;
    this.errorMsg = '';

    try {
      await this.auth.linkGoogleAccount(idToken);
      this.notifications.success('Google account linked');
      this.router.refresh('profile');
    } catch (e) {
      this.errorMsg = e.message || 'Unable to link Google account';
    } finally {
      this.isLinkingGoogle = false;
    }
  }
}
