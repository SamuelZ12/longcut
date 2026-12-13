import { formatCount } from '@/lib/utils';
import type { SubscriptionSummary } from '@/lib/subscription-manager';
import { Badge } from '@/components/ui/badge';

function formatResetCopy(value: string) {
  const date = new Date(value);
  if (!value || Number.isNaN(date.getTime())) return 'Rolling 30-day window';
  const days = Math.round((date.getTime() - Date.now()) / 86400000);
  if (days <= 0) return 'Resets soon';
  if (days < 7) return `Resets in ${formatCount(days, 'day')}`;
  return `Resets ${date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`;
}

export function UsageIndicator({ usage, pastDue }: { usage: SubscriptionSummary['usage']; pastDue: boolean }) {
  const { counted, baseLimit, baseRemaining, topupRemaining, totalRemaining, resetAt } = usage;
  const used = Math.max(0, baseLimit - baseRemaining);
  const progress = Math.min(100, used / Math.max(1, baseLimit) * 100) || 0;
  const label = 'Monthly usage';
  const baseUsageCopy = baseLimit ? `${used}/${baseLimit} videos` : `${counted} videos`;

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between text-sm">
        <div className="flex items-center gap-2">
          <span className="font-semibold">{label}</span>
          {pastDue && (
            <Badge variant="destructive" className="text-xs">
              Payment past due
            </Badge>
          )}
        </div>
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">{baseUsageCopy}</span>
          {topupRemaining > 0 && (
            <Badge variant="outline" className="text-xs">
              +{topupRemaining} credits
            </Badge>
          )}
        </div>
      </div>

      <div aria-valuemax={100} aria-valuemin={0} role="progressbar"
        aria-label={label} aria-valuenow={Math.round(progress)} data-slot="progress"
        className="bg-primary/20 relative w-full overflow-hidden rounded-full h-2">
        <div data-slot="progress-indicator"
          className="bg-primary h-full w-full flex-1 transition-all"
          style={{ transform: `translateX(-${100 - progress}%)` }} />
      </div>

      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>{formatResetCopy(resetAt)}</span>
        <span>{totalRemaining} total remaining</span>
      </div>
    </div>
  );
}
