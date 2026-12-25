import type { PushToast } from '@/hooks/useToast';
import { copyText } from '@/lib/clipboard';
import { cn } from '@/lib/cn';
import { CopyLink } from './Icons';

interface ShareButtonsProps {
  url: string;
  title: string;
  /** The main thing to do on the page. */
  primary?: boolean;
  /** Fits at the end of a line of text. */
  small?: boolean;
  pushToast: PushToast;
}

export function ShareButtons({
  url,
  title,
  primary = false,
  small = false,
  pushToast,
}: ShareButtonsProps) {
  const copy = async () => {
    if (await copyText(url)) pushToast('Link copied');
    else pushToast('The link could not be copied.', 'error');
  };

  const share = async () => {
    if (typeof navigator.share === 'function') {
      try {
        await navigator.share({ title, url });
        return;
      } catch (err) {
        // AbortError = the reader closed the share sheet.
        if ((err as Error).name === 'AbortError') return;
      }
    }
    await copy();
  };

  return (
    <div className={cn('flex', small ? 'flex-none gap-2' : 'gap-2.5')}>
      <button
        type="button"
        onClick={() => void share()}
        className={cn('btn', small ? 'btn-sm' : 'flex-1', primary && 'btn-primary')}
      >
        Share
      </button>
      <button
        type="button"
        onClick={() => void copy()}
        className={cn('btn btn-icon', small && 'btn-sm')}
        aria-label="Copy the link"
      >
        <CopyLink />
      </button>
    </div>
  );
}
