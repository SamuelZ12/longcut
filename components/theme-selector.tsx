"use client";

import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { ArrowUp, ChevronLeft, ChevronRight, Plus, X } from "lucide-react";
import { useTopicTranslation } from "@/lib/hooks/use-translated-labels";
import { TranslationRequestHandler } from "@/lib/types";

const directions = [{ delta: -200, Icon: ChevronLeft, label: "Scroll left" }, { delta: 200, Icon: ChevronRight, label: "Scroll right" }];

interface ThemeSelectorProps {
  themes: string[];
  selectedTheme: string | null;
  onSelect: (theme: string | null) => void;
  isLoading?: boolean;
  error?: string | null;
  selectedLanguage?: string | null;
  onRequestTranslation?: TranslationRequestHandler;
}

// Give each label its own request lifetime. Adding a custom theme should
// leave the choices already translated on screen.
function ThemeLabel({ text, labelKey, language, translate }: {
  text: string; labelKey?: string; language: string | null; translate?: TranslationRequestHandler;
}) {
  const prefix = labelKey ?? `theme:${text}`;
  return useTopicTranslation(text, language && `${prefix}:${language}`, translate, labelKey ? text : undefined);
}

export function ThemeSelector({
  themes,
  selectedTheme,
  onSelect,
  isLoading = false,
  error = null,
  selectedLanguage = null,
  onRequestTranslation,
}: ThemeSelectorProps) {
  const [customThemes, setCustomThemes] = useState<string[]>([]);
  const baseThemes = useMemo(() => themes.slice(0, 3), [themes]);
  const displayThemes = useMemo(
    () => [...baseThemes, ...customThemes.filter(theme => !baseThemes.includes(theme))],
    [baseThemes, customThemes],
  );
  const rememberTheme = useCallback((theme: string | null) => {
    if (theme && !baseThemes.includes(theme)) {
      setCustomThemes(prev => prev.includes(theme) ? prev : [...prev, theme]);
    }
  }, [baseThemes]);
  useEffect(() => rememberTheme(selectedTheme), [rememberTheme, selectedTheme]);

  const [input, setInput] = useState<string | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);
  const showCustomInput = input !== null;
  const message = validationError || error;
  const trimmedValue = input?.trim() ?? "";
  const [canScroll, setCanScroll] = useState(false);
  const selectedCustom = customThemes.find(theme => theme === selectedTheme);
  const controls = showCustomInput ? {
    customActive: true, activeTheme: undefined, tabIndex: -1, arrows: false,
    trigger: "opacity-0 pointer-events-none", list: "blur-[2px] opacity-50 pointer-events-none",
  } : {
    customActive: !!selectedCustom, activeTheme: selectedTheme, tabIndex: 0, arrows: canScroll,
    trigger: "", list: "",
  };
  const inputRef = useRef<HTMLInputElement>(null);
  const scrollContainerRef = useRef<HTMLDivElement>(null);
  const translation = { language: selectedLanguage, translate: onRequestTranslation };

  const buttonClasses = (isActive: boolean) =>
    cn(
      "rounded-full px-3 py-1 text-sm transition-colors",
      isActive
        ? "bg-primary text-primary-foreground shadow-sm"
        : "bg-muted/40 text-muted-foreground hover:text-foreground hover:bg-muted/60"
    );

  function editTheme(value: string | null) {
    setInput(value);
    setValidationError(null);
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (isLoading) return;
    if (!trimmedValue) return setValidationError("Enter a theme to focus on.");
    if (trimmedValue.length > 60) return setValidationError("Keep themes under 60 characters.");
    rememberTheme(trimmedValue);
    editTheme(null);
    onSelect(trimmedValue);
  }

  function checkScroll() {
    const container = scrollContainerRef.current;
    if (!container) return;
    const { scrollWidth, clientWidth, scrollLeft } = container;
    setCanScroll(scrollLeft > 0 || scrollLeft < scrollWidth - clientWidth - 1);
  }

  useEffect(() => {
    checkScroll();
    const container = scrollContainerRef.current;
    if (container && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(checkScroll);
      observer.observe(container);
      for (const button of container.children) observer.observe(button);
      return () => observer.disconnect();
    }
    window.addEventListener("resize", checkScroll);
    return () => window.removeEventListener("resize", checkScroll);
  }, [displayThemes, selectedTheme, showCustomInput]);

  function scroll(left: number) {
    scrollContainerRef.current?.scrollBy({ left, behavior: "smooth" });
    setTimeout(checkScroll, 300);
  }

  return (
    <div className="flex w-full flex-col items-stretch gap-3">
      <div className="relative flex items-center gap-2 pe-[72px]">
        <Button
          type="button"
          size="sm"
          className={cn(
            buttonClasses(controls.customActive),
            "flex items-center gap-1.5 transition-all duration-200 flex-shrink-0",
            controls.trigger
          )}
          onClick={() => {
            editTheme(selectedCustom ?? "");
            requestAnimationFrame(() => inputRef.current?.focus({ preventScroll: true }));
          }}
          disabled={isLoading}
          tabIndex={controls.tabIndex}
        >
          <Plus className="h-3.5 w-3.5" />
          <ThemeLabel {...translation} text="Your Topic" labelKey="ui_label:your_topic" />
        </Button>

        <div
          ref={scrollContainerRef}
          onScroll={checkScroll}
          className={cn(
            "flex items-center gap-2 overflow-x-auto overflow-y-visible scrollbar-hide flex-1 transition-all duration-200 bg-transparent py-6 my-[-24px]",
            controls.list
          )}
          style={{ scrollbarWidth: "none", msOverflowStyle: "none" }}
        >
          {[null, ...displayThemes].map(theme => (
            <Button
              key={theme ?? ""}
              type="button"
              size="sm"
              className={cn(buttonClasses(controls.activeTheme === theme), "transition-all duration-200 flex-shrink-0")}
              onClick={() => onSelect(selectedTheme === theme ? null : theme)}
              tabIndex={controls.tabIndex}
            >
              {theme === null
                ? <ThemeLabel {...translation} text="Overall highlights" labelKey="ui_label:overall_highlights" />
                : <ThemeLabel {...translation} text={theme} />}
            </Button>
          ))}
        </div>

        {controls.arrows && (
          <div className="absolute right-0 top-0 flex items-center z-[5]">
            <div className="absolute right-0 top-0 bottom-0 w-8 bg-gradient-to-r from-transparent via-background/50 to-background pointer-events-none" />

            <div className="relative flex items-center justify-center flex-shrink-0 backdrop-blur-sm bg-white rounded-full p-0.5 shadow-[-1px_4px_21.8px_0_rgba(0,0,0,0.25)]">
              {directions.map(({ delta, Icon, label }) => (
                <Button key={delta} aria-label={label} type="button" size="icon" variant="ghost" onClick={() => scroll(delta)}
                  className="h-7 w-7 rounded-full text-muted-foreground hover:text-foreground">
                  <Icon className="h-3.5 w-3.5" />
                </Button>
              ))}
            </div>
          </div>
        )}

        {showCustomInput && (
          <div className="absolute left-0 top-0 z-10">
            <div className="flex items-center gap-2 rounded-full bg-transparent">
              <Button
                type="button"
                size="icon"
                variant="ghost"
                className="h-8 w-8 rounded-full bg-muted text-muted-foreground transition-all duration-200"
                aria-label="Close theme editor"
                onClick={() => editTheme(null)}
              >
                <X className="h-4 w-4" />
              </Button>

              <form className="relative" onSubmit={handleSubmit}>
                <Input
                  ref={inputRef}
                  value={input}
                  onChange={event => editTheme(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") {
                      event.preventDefault();
                      editTheme(null);
                    }
                  }}
                  placeholder="Input your topics"
                  disabled={isLoading}
                  className="h-8 w-[300px] rounded-full bg-muted border-0 px-3 pr-10 text-sm transition-all duration-300 ease-in-out"
                />
                <Button
                  type="submit"
                  aria-label="Apply theme"
                  size="icon"
                  variant="ghost"
                  disabled={!trimmedValue || isLoading}
                  className="absolute right-1 top-1/2 h-6 w-6 -translate-y-1/2 rounded-full text-muted-foreground hover:text-foreground disabled:opacity-40"
                >
                  <ArrowUp className="h-4 w-4" />
                </Button>
              </form>
            </div>
          </div>
        )}
      </div>

      {message && <p className="text-xs text-destructive text-center">{message}</p>}
    </div>
  );
}
