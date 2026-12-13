"use client"

import { styled } from "./styled"
import * as TabsPrimitive from "@radix-ui/react-tabs"

export const Tabs = styled(TabsPrimitive.Root, "tabs", "flex flex-col gap-2")

export const TabsList = styled(TabsPrimitive.List, "tabs-list",
  "bg-neutral-100 text-muted-foreground inline-flex h-9 w-fit items-center justify-center rounded-2xl p-[3px]"
)

export const TabsTrigger = styled(TabsPrimitive.Trigger, "tabs-trigger",
  "data-[state=active]:bg-background dark:data-[state=active]:text-foreground focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:outline-ring dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 text-foreground dark:text-muted-foreground inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-xl border border-transparent px-2 py-1 text-sm font-medium whitespace-nowrap transition-[color,box-shadow] focus-visible:ring-[3px] focus-visible:outline-1 disabled:pointer-events-none disabled:opacity-50 data-[state=active]:shadow-[0px_0px_12px_0px_rgba(0,0,0,0.1)] [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
)

export const TabsContent = styled(TabsPrimitive.Content, "tabs-content", "flex-1 outline-none")
