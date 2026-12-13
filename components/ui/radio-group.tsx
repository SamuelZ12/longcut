"use client"

import * as React from "react"
import * as Radio from "@radix-ui/react-radio-group"
import { Circle } from "lucide-react"
import { cn } from "@/lib/utils"

export function RadioGroup({ className, ...props }: React.ComponentProps<typeof Radio.Root>) {
  return <Radio.Root className={cn("grid gap-2", className)} {...props} />
}

export function RadioGroupItem({ className, children, ...props }: React.ComponentProps<typeof Radio.Item>) {
  return (
    <Radio.Item className={cn(
      "text-primary ring-ring focus-visible:ring-ring/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 peer relative h-4 w-4 shrink-0 rounded-full border border-primary data-[state=checked]:border-[6px] data-[state=checked]:border-primary",
      className
    )} {...props}>
      <Radio.Indicator className="absolute inset-0 flex items-center justify-center">
        <Circle className="h-3.5 w-3.5 fill-current text-current" />
      </Radio.Indicator>
      {children}
    </Radio.Item>
  )
}
