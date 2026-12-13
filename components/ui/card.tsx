import { styled } from "./styled"

export const Card = styled("div", "card",
  "bg-card text-card-foreground flex flex-col gap-6 rounded-3xl border py-6 shadow-[0px_18px_59.6px_0px_rgba(0,0,0,0.06)]"
)

export const CardHeader = styled("div", "card-header",
  "@container/card-header grid auto-rows-min grid-rows-[auto_auto] items-start gap-1.5 px-6 has-data-[slot=card-action]:grid-cols-[1fr_auto] [.border-b]:pb-6"
)

export const CardTitle = styled("div", "card-title", "leading-none font-semibold")

export const CardDescription = styled("div", "card-description", "text-muted-foreground text-sm")

export const CardContent = styled("div", "card-content", "px-6")

export const CardFooter = styled("div", "card-footer", "flex items-center px-6 [.border-t]:pt-6")
