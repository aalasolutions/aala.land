export const AI_KEY_UNLIMITED = 'Unlimited with your own key';
export const AI_KEY_BROKEN = 'Your AI key stopped working';

// Reads the GET /whatsapp/ai payload, wrapped or not, into the AI usage meter fields.
export function parseAiUsage(result) {
  const ai = result?.data ?? result;
  return {
    creditsLimit: ai?.creditsLimit ?? null,
    creditsUsed: ai?.creditsUsed ?? null,
    creditsResetsAt: ai?.creditsResetsAt ?? null,
    byok: ai?.byok === true,
    keyConfigured: ai?.keyConfigured === true,
  };
}
