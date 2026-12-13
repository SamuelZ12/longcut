import * as React from "react"
import { cn } from "@/lib/utils"

export function Separator({ className }: Pick<React.ComponentProps<"div">, "className">) {
  return (
    <div
      data-orientation="horizontal"
      role="none"
      data-slot="separator"
      className={cn(
        "bg-border shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        className
      )}
    />
  )
}
