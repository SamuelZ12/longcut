import { styled } from "./styled"
import * as React from "react"
import { cn } from "@/lib/utils"

const variants = {
  default: "bg-card text-card-foreground",
  destructive:
    "text-destructive bg-card [&>svg]:text-current *:data-[slot=alert-description]:text-destructive/90",
}

export function Alert({
  className, variant = "default", ...props
}: React.ComponentProps<"div"> & { variant?: keyof typeof variants }) {
  return (
    <div
      data-slot="alert"
      role="alert"
      className={cn(
        "relative w-full rounded-lg border px-4 py-3 text-sm grid has-[>svg]:grid-cols-[calc(var(--spacing)*4)_1fr] grid-cols-[0_1fr] has-[>svg]:gap-x-3 gap-y-0.5 items-start [&>svg]:size-4 [&>svg]:translate-y-0.5 [&>svg]:text-current",
        variants[variant], className
      )}
      {...props}
    />
  )
}

export const AlertTitle = styled("div", "alert-title",
  "col-start-2 line-clamp-1 min-h-4 font-medium tracking-tight"
)

export const AlertDescription = styled("div", "alert-description",
  "text-muted-foreground col-start-2 grid justify-items-start gap-1 text-sm [&_p]:leading-relaxed"
)
