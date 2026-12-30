import * as React from 'react';
import { AlertCircle, Check, CheckCircle2, Clock, Copy, Globe } from 'lucide-react';
import { Badge } from '#app/components/ui/badge';
import { cn } from '#app/lib/utils';

export function formatRelativeTime(iso: string): string {
  const diffMs = Date.now() - new Date(iso).getTime();

  if (diffMs <= -60_000) {
    const futureMins = Math.ceil(-diffMs / 60_000);
    if (futureMins < 60) return `in ${futureMins}m`;
    const futureHours = Math.ceil(futureMins / 60);
    if (futureHours < 24) return `in ${futureHours}h`;
    const futureDays = Math.ceil(futureHours / 24);
    return `in ${futureDays}d`;
  }

  const mins = Math.floor(diffMs / 60_000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}

export function ReviewStatusBadge({
  status,
  showCancelled = false,
  className,
}: {
  status: string;
  showCancelled?: boolean;
  className?: string;
}) {
  if (status === 'pending') {
    return (
      <Badge
        variant="outline"
        className={cn(
          'gap-1 border-amber-500/40 bg-amber-500/10 text-amber-700 dark:text-amber-300',
          className,
        )}
      >
        <Clock className="h-3 w-3" />
        Waiting review
      </Badge>
    );
  }
  if (status === 'approved') {
    return (
      <Badge
        variant="outline"
        className={cn(
          'gap-1 border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
          className,
        )}
      >
        <CheckCircle2 className="h-3 w-3" />
        Approved
      </Badge>
    );
  }
  if (status === 'changes_requested') {
    return (
      <Badge
        variant="outline"
        className={cn(
          'gap-1 border-rose-500/40 bg-rose-500/10 text-rose-700 dark:text-rose-300',
          className,
        )}
      >
        <AlertCircle className="h-3 w-3" />
        Changes requested
      </Badge>
    );
  }
  if (status === 'cancelled' && showCancelled) {
    return (
      <Badge
        variant="outline"
        className={cn(
          'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400',
          className,
        )}
      >
        Cancelled
      </Badge>
    );
  }
  return null;
}

export function LiveHealthBadge({
  status,
  showPrefix = false,
  className,
}: {
  status: string;
  showPrefix?: boolean;
  className?: string;
}) {
  const isOnline = status === 'online';
  return (
    <Badge
      variant="outline"
      className={cn(
        'gap-1',
        isOnline
          ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
          : 'border-zinc-300 text-zinc-600 dark:border-zinc-700 dark:text-zinc-400',
        className,
      )}
    >
      <Globe className="h-3 w-3" />
      {showPrefix ? `Live · ${status}` : status}
    </Badge>
  );
}

export function CopyLinkButton({
  url,
  label = 'Copy link',
  className,
  iconClassName = 'h-3.5 w-3.5',
}: {
  url: string;
  label?: string;
  className?: string;
  iconClassName?: string;
}) {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);

  React.useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
      }
      timerRef.current = setTimeout(() => {
        setCopied(false);
        timerRef.current = null;
      }, 2000);
    } catch {
      // Clipboard API unavailable in non-secure contexts
    }
  };

  return (
    <button
      type="button"
      onClick={() => {
        void handleCopy();
      }}
      title={copied ? 'Copied!' : label}
      aria-label={copied ? 'Copied link' : label}
      className={className}
    >
      {copied ? (
        <Check className={cn(iconClassName, 'text-emerald-600 dark:text-emerald-400')} />
      ) : (
        <Copy className={iconClassName} />
      )}
    </button>
  );
}
