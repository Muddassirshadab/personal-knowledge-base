import { submitDraft } from './capture.mjs';
export const PkbCloudCapture = async () => ({
  event: async ({ event }) => {
    if (event?.type !== 'session.idle') return;
    try { await submitDraft('opencode'); }
    catch { if (process.env.PKB_AGENT_QUIET !== '1') console.error('PKB capture was not sent; the outbox is unchanged.'); }
  },
});
