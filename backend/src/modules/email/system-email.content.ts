// Routes through renderLayout so footer changes propagate; returns a text fallback for MailService.
import { renderLayout, esc, p } from './system-email.templates';
import { formatDateLong } from '../../shared/utils/region-time.util';
import { currencyMinorDigits } from '../billing/billing-currency.util';
import { AI_KEY_TAB_LABEL } from '../ai/ai.constants';

export interface RenderedEmail {
  subject: string;
  html: string;
  text: string;
}

function money(amountMinor: number, currency: string): string {
  const digits = currencyMinorDigits(currency);
  const major = (amountMinor / 10 ** digits).toFixed(digits);
  return `${currency.toUpperCase()} ${major}`;
}

export function welcomeEmail(vars: {
  name: string;
  loginUrl: string;
}): RenderedEmail {
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(`Welcome to AALA.LAND. Your workspace is ready.`) +
    p(
      `Add your properties, track leads on the Kanban board, and manage your team from one place.`,
    );
  return {
    subject: `Welcome to AALA.LAND, ${vars.name}`,
    html: renderLayout({
      title: 'Welcome to AALA.LAND',
      previewText: `Your workspace is ready.`,
      bodyHtml: body,
      cta: { label: 'Open your dashboard', url: vars.loginUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Welcome to AALA.LAND. Your workspace is ready.`,
      ``,
      `Open your dashboard: ${vars.loginUrl}`,
    ].join('\n'),
  };
}

export function passwordResetEmail(vars: {
  name: string;
  resetUrl: string;
  expiresMinutes: number;
}): RenderedEmail {
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `We received a request to reset your AALA.LAND password. Click the button below to choose a new one.`,
    ) +
    p(
      `This link expires in ${vars.expiresMinutes} minutes. If you did not request this, you can safely ignore this email.`,
    );
  return {
    subject: 'Reset your AALA.LAND password',
    html: renderLayout({
      title: 'Reset your password',
      previewText: 'Choose a new password for your AALA.LAND account.',
      bodyHtml: body,
      cta: { label: 'Reset password', url: vars.resetUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Reset your AALA.LAND password using the link below:`,
      vars.resetUrl,
      ``,
      `This link expires in ${vars.expiresMinutes} minutes. If you did not request this, ignore this email.`,
    ].join('\n'),
  };
}

export function inviteEmail(vars: {
  name: string;
  role: string;
  companyName: string;
  inviteUrl: string;
}): RenderedEmail {
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `You have been invited to join <strong>${esc(vars.companyName)}</strong> on AALA.LAND as ${esc(vars.role)}.`,
    ) +
    p(`Set your password to activate your account. This link expires in 72 hours.`);
  return {
    subject: `You have been invited to ${vars.companyName} on AALA.LAND`,
    html: renderLayout({
      title: 'You have been invited',
      previewText: `Join ${vars.companyName} on AALA.LAND.`,
      bodyHtml: body,
      cta: { label: 'Activate your account', url: vars.inviteUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `You have been invited to join ${vars.companyName} on AALA.LAND as ${vars.role}.`,
      ``,
      `Activate your account: ${vars.inviteUrl}`,
      ``,
      `This link expires in 72 hours.`,
    ].join('\n'),
  };
}

export function memberAddedEmail(vars: {
  name: string;
  role: string;
  companyName: string;
  loginUrl: string;
}): RenderedEmail {
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `You have been added to <strong>${esc(vars.companyName)}</strong> on AALA.LAND as ${esc(vars.role)}.`,
    ) +
    p(
      `Your company admin has set your password. Contact them for it, then sign in.`,
    );
  return {
    subject: `You have been added to ${vars.companyName} on AALA.LAND`,
    html: renderLayout({
      title: 'You have been added',
      previewText: `Your account at ${vars.companyName} is ready.`,
      bodyHtml: body,
      cta: { label: 'Sign in', url: vars.loginUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `You have been added to ${vars.companyName} on AALA.LAND as ${vars.role}.`,
      `Your company admin has set your password. Contact them for it, then sign in.`,
      ``,
      `Sign in: ${vars.loginUrl}`,
    ].join('\n'),
  };
}

export function quotaExceededEmail(vars: {
  name: string;
  resourceLabel: string;
  detail: string;
  upgradeUrl: string;
}): RenderedEmail {
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `Your account has reached its <strong>${esc(vars.resourceLabel)}</strong> limit.`,
    ) +
    p(esc(vars.detail)) +
    p(`Upgrade your plan or add a seat to keep going.`);
  return {
    subject: `You have reached your ${vars.resourceLabel} limit`,
    html: renderLayout({
      title: `${vars.resourceLabel} limit reached`,
      previewText: `Upgrade to increase your ${vars.resourceLabel}.`,
      bodyHtml: body,
      cta: { label: 'Upgrade your plan', url: vars.upgradeUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Your account has reached its ${vars.resourceLabel} limit.`,
      vars.detail,
      ``,
      `Upgrade your plan: ${vars.upgradeUrl}`,
    ].join('\n'),
  };
}

export function aiKeyFailedEmail(vars: {
  name: string;
  detail: string;
  canManageKey: boolean;
  settingsUrl: string;
}): RenderedEmail {
  const ctaLabel = vars.canManageKey
    ? `Open ${AI_KEY_TAB_LABEL}`
    : 'Open Company page';
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(`Your company's own AI key stopped working.`) +
    p(esc(vars.detail)) +
    p(`Your staff can still reply manually.`);
  return {
    subject: 'Your AI key stopped working',
    html: renderLayout({
      title: 'Your AI key stopped working',
      previewText: 'AI replies are affected until the key works again.',
      bodyHtml: body,
      cta: { label: ctaLabel, url: vars.settingsUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Your company's own AI key stopped working.`,
      vars.detail,
      `Your staff can still reply manually.`,
      ``,
      `${ctaLabel}: ${vars.settingsUrl}`,
    ].join('\n'),
  };
}

export function purchaseConfirmationEmail(vars: {
  name: string;
  planLabel: string;
  seats: number;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const seatLine =
    vars.seats > 0
      ? p(`Seats: <strong>${vars.seats}</strong>`)
      : '';
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(`Your subscription is active. Thank you for choosing AALA.LAND.`) +
    p(`Plan: <strong>${esc(vars.planLabel)}</strong>`) +
    seatLine;
  return {
    subject: `Your AALA.LAND ${vars.planLabel} subscription is active`,
    html: renderLayout({
      title: 'Your subscription is active',
      previewText: `Your ${vars.planLabel} plan is now active.`,
      bodyHtml: body,
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Your AALA.LAND subscription is active.`,
      `Plan: ${vars.planLabel}`,
      vars.seats > 0 ? `Seats: ${vars.seats}` : '',
      ``,
      `View billing: ${vars.billingUrl}`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export function upcomingInvoiceEmail(vars: {
  name: string;
  renewalDate: Date;
  amountMinor: number | null;
  currency: string | null;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const when = formatDateLong(vars.renewalDate);
  const amountLine =
    vars.amountMinor != null && vars.currency
      ? p(
          `Expected charge: <strong>${money(vars.amountMinor, vars.currency)}</strong>`,
        )
      : '';
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `This is a reminder that your AALA.LAND subscription renews on <strong>${when}</strong>.`,
    ) +
    amountLine +
    p(`No action is needed if your payment details are up to date.`);
  return {
    subject: `Your AALA.LAND subscription renews on ${when}`,
    html: renderLayout({
      title: 'Your subscription renews soon',
      previewText: `Your plan renews on ${when}.`,
      bodyHtml: body,
      cta: { label: 'Manage billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Your AALA.LAND subscription renews on ${when}.`,
      vars.amountMinor != null && vars.currency
        ? `Expected charge: ${money(vars.amountMinor, vars.currency)}`
        : '',
      ``,
      `Manage billing: ${vars.billingUrl}`,
    ]
      .filter(Boolean)
      .join('\n'),
  };
}

export function paymentSucceededEmail(vars: {
  name: string;
  amountMinor: number;
  currency: string;
  invoiceUrl: string | null;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const amount = money(vars.amountMinor, vars.currency);
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(`We received your payment of <strong>${amount}</strong>. Thank you.`) +
    p(`A receipt is available from your billing page.`);
  return {
    subject: `Payment received: ${amount}`,
    html: renderLayout({
      title: 'Payment received',
      previewText: `We received your payment of ${amount}.`,
      bodyHtml: body,
      cta: {
        label: vars.invoiceUrl ? 'View invoice' : 'View billing',
        url: vars.invoiceUrl || vars.billingUrl,
      },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `We received your payment of ${amount}. Thank you.`,
      ``,
      `Invoice: ${vars.invoiceUrl || vars.billingUrl}`,
    ].join('\n'),
  };
}

/** Zero-charge notice: paid from credit, or credit issued. */
export function settledWithoutChargeEmail(vars: {
  name: string;
  creditAppliedMinor: number;
  creditIssuedMinor: number;
  currency: string;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const applied = money(vars.creditAppliedMinor, vars.currency);
  const issued = money(vars.creditIssuedMinor, vars.currency);
  const lines: string[] = [];
  if (vars.creditAppliedMinor > 0) {
    lines.push(
      `An invoice of ${applied} was paid in full from your account credit balance.`,
    );
  }
  if (vars.creditIssuedMinor > 0) {
    lines.push(
      `A change to your subscription added ${issued} to your account credit balance. It will be used on your future invoices.`,
    );
  }
  lines.push(`Nothing was charged to your payment method.`);
  const subject =
    vars.creditAppliedMinor > 0
      ? `Invoice paid from your credit balance: ${applied}`
      : `Credit added to your balance: ${issued}`;
  const body =
    p(`Hi ${esc(vars.name)},`) + lines.map((line) => p(line)).join('');
  return {
    subject,
    html: renderLayout({
      title:
        vars.creditAppliedMinor > 0
          ? 'Invoice paid from credit'
          : 'Credit added to your balance',
      previewText: lines[0],
      bodyHtml: body,
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      ...lines,
      ``,
      `View billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

export function paymentFailedEmail(vars: {
  name: string;
  amountMinor: number;
  currency: string;
  attemptCount: number | null;
  billingUrl: string;
}): RenderedEmail {
  const amount = money(vars.amountMinor, vars.currency);
  const attemptLine =
    vars.attemptCount && vars.attemptCount > 1
      ? p(`This was attempt ${vars.attemptCount}.`)
      : '';
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `We could not process your payment of <strong>${amount}</strong>. Your account is now past due.`,
    ) +
    attemptLine +
    p(`Update your payment method to avoid losing access to your plan.`);
  return {
    subject: `Action needed: payment failed (${amount})`,
    html: renderLayout({
      title: 'Payment failed',
      previewText: `We could not process your payment of ${amount}.`,
      bodyHtml: body,
      cta: { label: 'Update payment method', url: vars.billingUrl },
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `We could not process your payment of ${amount}. Your account is now past due.`,
      `Update your payment method: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

function dateTimeUtc(at: Date): string {
  return `${formatDateLong(at)} at ${at.toISOString().slice(11, 16)} UTC`;
}

export function downgradeRequestedEmail(vars: {
  name: string;
  effectiveAt: Date;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const when = dateTimeUtc(vars.effectiveAt);
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(
      `We received your request to move to the Free plan. Your paid plan ends on <strong>${when}</strong>. Until then nothing changes.`,
    ) +
    p(
      `To keep your plan, open your billing page and choose Keep my plan before that time.`,
    ) +
    p(
      `Now is the time to export any data you need. After the plan ends, the unused days of your current period are refunded to your payment method.`,
    );
  return {
    subject: `Your AALA.LAND plan ends on ${when}`,
    html: renderLayout({
      title: 'Your plan is ending',
      previewText: `Your paid plan ends on ${when}.`,
      bodyHtml: body,
      cta: { label: 'Manage billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `We received your request to move to the Free plan. Your paid plan ends on ${when}. Until then nothing changes.`,
      `To keep your plan, open your billing page and choose Keep my plan before that time.`,
      `Now is the time to export any data you need. After the plan ends, the unused days of your current period are refunded to your payment method.`,
      ``,
      `Manage billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

export function refundRequestedEmail(vars: {
  name: string;
  amountMinor: number;
  currency: string;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const amount = money(vars.amountMinor, vars.currency);
  const body =
    p(`Hi ${esc(vars.name)},`) +
    p(`Your paid plan has ended and your account is now on the Free plan.`) +
    p(
      `We have requested a refund of <strong>${amount}</strong> for the unused days. It reaches your payment method once the payment provider confirms it.`,
    );
  return {
    subject: `Refund requested: ${amount}`,
    html: renderLayout({
      title: 'Your plan has ended',
      previewText: `We have requested a refund of ${amount}.`,
      bodyHtml: body,
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      `Your paid plan has ended and your account is now on the Free plan.`,
      `We have requested a refund of ${amount} for the unused days. It reaches your payment method once the payment provider confirms it.`,
      ``,
      `View billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

const REFUND_OUTCOME = {
  approved: {
    title: 'Refund approved',
    line: (amount: string) =>
      `Your refund of ${amount} was approved. Card refunds usually take 3 to 5 working days to appear.`,
  },
  rejected: {
    title: 'Refund not approved',
    line: (amount: string) =>
      `Your refund of ${amount} was not approved by the payment provider. Reply to this email and we will make it right.`,
  },
  reversed: {
    title: 'Refund reversed',
    line: (amount: string) =>
      `Your refund of ${amount} was reversed by the payment provider and did not reach your payment method. Reply to this email and we will make it right.`,
  },
} as const;

export function refundSettledEmail(vars: {
  name: string;
  amountMinor: number;
  currency: string;
  outcome: keyof typeof REFUND_OUTCOME;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const amount = money(vars.amountMinor, vars.currency);
  const outcome = REFUND_OUTCOME[vars.outcome];
  const line = outcome.line(amount);
  return {
    subject: `${outcome.title}: ${amount}`,
    html: renderLayout({
      title: outcome.title,
      previewText: line,
      bodyHtml: p(`Hi ${esc(vars.name)},`) + p(esc(line)),
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      line,
      ``,
      `View billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

export function downgradeCancelledEmail(vars: {
  name: string;
  reason: string;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const lines = [
    `Your request to move to the Free plan has been cancelled.`,
    vars.reason,
    `Your paid plan continues and keeps renewing as before. You can request the move to Free again from your billing page.`,
  ];
  return {
    subject: 'Your request to move to the Free plan was cancelled',
    html: renderLayout({
      title: 'Downgrade request cancelled',
      previewText: lines[0],
      bodyHtml:
        p(`Hi ${esc(vars.name)},`) + lines.map((line) => p(esc(line))).join(''),
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      ...lines,
      ``,
      `View billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}

export function refundFailedEmail(vars: {
  name: string;
  amountMinor: number;
  currency: string;
  billingUrl: string;
  unsubscribeUrl?: string;
}): RenderedEmail {
  const amount = money(vars.amountMinor, vars.currency);
  const lines = [
    `Your refund of ${amount} for the unused days could not be sent automatically.`,
    `Reply to this email and we will complete it.`,
  ];
  return {
    subject: `Your refund of ${amount} could not be sent automatically`,
    html: renderLayout({
      title: 'Your refund needs a reply',
      previewText: lines[0],
      bodyHtml:
        p(`Hi ${esc(vars.name)},`) + lines.map((line) => p(esc(line))).join(''),
      cta: { label: 'View billing', url: vars.billingUrl },
      unsubscribeUrl: vars.unsubscribeUrl,
    }),
    text: [
      `Hi ${vars.name},`,
      ``,
      ...lines,
      ``,
      `View billing: ${vars.billingUrl}`,
    ].join('\n'),
  };
}
