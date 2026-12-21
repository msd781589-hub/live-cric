import { copyText } from './api';
import { toast } from './toast';

export type ShareOutcome = 'shared' | 'copied' | 'cancelled' | 'failed';

/** Uses the native share sheet when available, otherwise copies the link. */
export async function shareLink(title: string, url: string): Promise<ShareOutcome> {
  const nav = navigator as Navigator & { share?: (data: ShareData) => Promise<void> };
  if (nav.share) {
    try {
      await nav.share({ title, text: `Watch ${title} live on LiveX`, url });
      return 'shared';
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') return 'cancelled';
      // fall through to clipboard copy
    }
  }
  const ok = await copyText(url);
  if (ok) {
    toast('Stream link copied to clipboard', 'success');
    return 'copied';
  }
  toast('Could not copy the link automatically — copy it from the address bar.', 'error');
  return 'failed';
}
