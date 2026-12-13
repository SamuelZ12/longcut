"use client"

import { styled } from "./styled"
import * as AvatarPrimitive from "@radix-ui/react-avatar"

export const Avatar = styled(AvatarPrimitive.Root, "avatar",
  "relative flex size-8 shrink-0 overflow-hidden rounded-full"
)

export const AvatarImage = styled(AvatarPrimitive.Image, "avatar-image", "aspect-square size-full")

export const AvatarFallback = styled(AvatarPrimitive.Fallback, "avatar-fallback",
  "bg-muted flex size-full items-center justify-center rounded-full"
)
