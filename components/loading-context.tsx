import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";

// Once metadata and captions arrive, the viewer replaces this loading card.
export function LoadingContext() {
  return (
    <div className="max-w-2xl mx-auto space-y-6">
      <Card className="p-6">
        <div className="flex gap-6">
          <Skeleton className="w-48 h-27 rounded-md" />
          <div className="flex-1 space-y-3">
            <Skeleton className="h-6 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
            <Skeleton className="h-16 w-full" />
          </div>
        </div>
      </Card>
    </div>
  );
}
