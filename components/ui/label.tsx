"use client"

import { styled } from "./styled"
import * as LabelPrimitive from "@radix-ui/react-label"

export const Label = styled(LabelPrimitive.Root, "label",
  "flex items-center gap-2 text-sm leading-none font-medium select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50"
)
