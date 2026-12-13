import { createElement, type ComponentProps, type ElementType } from 'react'
import { cn } from '@/lib/utils'

// Keep the wrapped element's props (including refs) and let callers override its defaults.
export function styled<T extends ElementType>(element: T, slot: string, classes: string) {
  function Styled({ className, ...props }: ComponentProps<T>) {
    return createElement(element, { 'data-slot': slot, className: cn(classes, className), ...props })
  }
  Styled.displayName = slot
  return Styled
}
