import EmberRouter from '@embroider/router';
import config from 'land/config/environment';

export default class Router extends EmberRouter {
  location = config.locationType;
  rootURL = config.rootURL;
}

Router.map(function () {
  this.route('index', { path: '/' });
  this.route('login');
  this.route('signup');
  this.route('accept-invite');
  this.route('reset-password');
  this.route('onboarding');

  this.route('dashboard');
  this.route('properties', function () {
    this.route('index', { path: '/' });
    this.route('detail', { path: '/:area_id' });
    this.route('unit', { path: '/:area_id/unit/:unit_id' });
  });
  this.route('leads');
  this.route('financials');
  this.route('commissions');
  this.route('leases', function () {
    this.route('index', { path: '/' });
    this.route('detail', { path: '/:lease_id' });
  });
  this.route('maintenance', function () {
    this.route('index', { path: '/' });
    this.route('detail', { path: '/:work_order_id' });
  });
  this.route('vendors');
  this.route('cheques');
  this.route('team');
  // Retired Owners routes redirect into Contacts so old links and bookmarks do not 404.
  this.route('owners', function () {
    this.route('index', { path: '/' });
    this.route('detail', { path: '/:owner_id' });
  });
  this.route('contacts', function () {
    this.route('index', { path: '/' });
    this.route('detail', { path: '/:contact_id' });
  });
  this.route('import', function () {
    this.route('contacts');
    this.route('units');
  });
  this.route('access-requests');
  // Development-only DataTable option showcase, a copy of the contacts list.
  this.route('table-options');
  this.route('documents');
  this.route('email-templates');
  this.route('whatsapp');
  this.route('reports');
  this.route('audit');
  this.route('history');
  this.route('profile');
  this.route('company');
  this.route('billing', function () {
    this.route('success');
    this.route('cancel');
  });
  this.route('checkout');
  this.route('admin', function () {
    this.route('overview');
    this.route('companies', function () {
      this.route('company', { path: '/:company_id' });
    });
    this.route('marketers');
    this.route('system');
  });
});
