import * as React from "react"
import { Loader2 } from "lucide-react"
import { cn } from "@/lib/utils"

const variants = {
  default:
    "bg-primary text-primary-foreground shadow-[0px_0px_12px_0px_rgba(0,0,0,0.1)] hover:bg-primary/90",
  destructive:
    "bg-destructive text-white shadow-[0px_0px_12px_0px_rgba(0,0,0,0.1)] hover:bg-destructive/90 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40 dark:bg-destructive/60",
  outline:
    "border bg-background shadow-[0px_0px_12px_0px_rgba(0,0,0,0.1)] hover:bg-accent hover:text-accent-foreground dark:bg-input/30 dark:border-input dark:hover:bg-input/50",
  secondary:
    "bg-secondary text-secondary-foreground shadow-[0px_0px_12px_0px_rgba(0,0,0,0.1)] hover:bg-secondary/80",
  ghost:
    "hover:bg-accent hover:text-accent-foreground dark:hover:bg-accent/50",
  link: "text-primary underline-offset-4 hover:underline",
  pill: "rounded-[59px] bg-white border border-[#f0f1f1] hover:bg-neutral-100 text-black",
}

const sizes = {
  default: "h-9 px-4 py-2 has-[>svg]:px-3",
  sm: "h-8 rounded-2xl gap-1.5 px-3 has-[>svg]:px-2.5",
  lg: "h-10 rounded-2xl px-6 has-[>svg]:px-4",
  icon: "size-9",
}

type Style = { variant?: keyof typeof variants; size?: keyof typeof sizes; className?: string }

export function buttonClass({ variant = "default", size = "default", className }: Style) {
  return cn(
    "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-2xl text-sm font-medium transition-all disabled:pointer-events-none disabled:opacity-50 [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
    variants[variant], sizes[size], className
  )
}

export function Button({ variant, size, className, ...props }: React.ComponentProps<"button"> & Style) {
  return <button data-slot="button" className={buttonClass({ variant, size, className })} {...props} />
}

export function BusyLabel({ busy, label, children }: { busy: boolean; label: string; children: React.ReactNode }) {
  return busy ? <><Loader2 className="mr-2 h-4 w-4 animate-spin" />{label}</> : children
}
