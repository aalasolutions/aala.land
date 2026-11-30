export const AI_KEY_UNLIMITED = 'Unlimited with your own key';
export const AI_KEY_BROKEN = 'Your AI key stopped working';
export const AI_KEY_QUOTA_ADMIN =
  'Your AI key account has run out of quota. AI replies resume once it has quota again.';
export const AI_KEY_QUOTA_STAFF =
  'AI replies are paused, the AI key account has no quota. Contact your company admin.';

// Reads the GET /whatsapp/ai payload, wrapped or not, into the AI usage meter fields.
export function parseAiUsage(result) {
  const ai = result?.data ?? result;
  return {
    creditsLimit: ai?.creditsLimit ?? null,
    creditsUsed: ai?.creditsUsed ?? null,
    creditsResetsAt: ai?.creditsResetsAt ?? null,
    byok: ai?.byok === true,
    keyConfigured: ai?.keyConfigured === true,
    keyStatus: ai?.keyStatus ?? null,
  };
}

// Meter line for a company on its own key; a quota-exhausted key stays configured but is paused.
export function byokUsageLabel(keyConfigured, keyStatus, isCompanyAdmin) {
  if (keyStatus === 'quota_exhausted') {
    return isCompanyAdmin ? AI_KEY_QUOTA_ADMIN : AI_KEY_QUOTA_STAFF;
  }
  return keyConfigured ? AI_KEY_UNLIMITED : AI_KEY_BROKEN;
}
