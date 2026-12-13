"use client";

import { useState, useEffect, useCallback, useRef } from "react";
import { createPortal } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Languages, ChevronDown, CheckCircle2, Circle, Search, Sparkles } from "lucide-react";
import { SUPPORTED_LANGUAGES, getLanguageName } from "@/lib/language-utils";
import { cn } from "@/lib/utils";

interface LanguageSelectorProps {
  showMenu?: boolean;
  activeTab: "transcript" | "chat" | "notes";
  selectedLanguage: string | null;
  availableLanguages?: string[];
  currentSourceLanguage?: string;
  isAuthenticated?: boolean;
  onTabSwitch: (tab: "transcript" | "chat" | "notes") => void;
  onLanguageChange?: (languageCode: string | null) => void;
  onRequestSignIn?: () => void;
}

function languageOptions(search: string, available?: string[], source?: string) {
  const native = new Set(available);
  if (source) native.add(source);
  const choices = new Map<string, { code: string; name: string; nativeName: string }>(
    SUPPORTED_LANGUAGES.map(lang => [lang.code, lang])
  );
  for (const code of native) {
    if (choices.has(code)) continue;
    const name = getLanguageName(code);
    const nativeName = code.toUpperCase();
    choices.set(code, { code, nativeName, name: name === 'English' ? nativeName : name });
  }
  const query = search.toLowerCase();
  return [...choices.values()]
    .filter(({ name, nativeName }) => [name, nativeName].some(text => text.toLowerCase().includes(query)))
    .map(lang => ({ ...lang, isNative: native.has(lang.code) }))
    .sort((a, b) => Number(b.isNative) - Number(a.isNative) || a.name.localeCompare(b.name));
}

export function LanguageSelector({
  activeTab, selectedLanguage, availableLanguages, currentSourceLanguage, isAuthenticated,
  onTabSwitch, onLanguageChange, onRequestSignIn, showMenu = true,
}: LanguageSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const [position, setPosition] = useState({ top: 0, left: 0 });
  const containerRef = useRef<HTMLDivElement>(null);
  const chevronRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // A click or another pointer movement supersedes any pending open or close.
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const cancelDelay = useCallback(() => clearTimeout(timer.current), []);
  const close = useCallback(() => {
    cancelDelay();
    setOpen(false);
    setSearch("");
  }, [cancelDelay]);

  function hover() {
    cancelDelay();
    if (open) return;
    timer.current = setTimeout(() => {
      setOpen(true);
      setSearch("");
    }, 175);
  }

  function leave(point?: React.MouseEvent) {
    cancelDelay();
    timer.current = setTimeout(() => {
      // Allow the pointer to cross the gap between the tab and the portal.
      if (point && menuRef.current?.contains(document.elementFromPoint(point.clientX, point.clientY))) return;
      close();
    }, 100);
  }

  useEffect(() => cancelDelay, [cancelDelay]);

  useEffect(() => {
    if (!open) return;
    function reposition() {
      const rect = chevronRef.current?.getBoundingClientRect();
      if (rect) setPosition({ top: rect.bottom + 4, left: rect.left - 200 });
    }
    function outside(event: MouseEvent) {
      const node = event.target as Node;
      if (!containerRef.current?.contains(node) && !menuRef.current?.contains(node)) close();
    }
    reposition();
    window.addEventListener("resize", reposition);
    window.addEventListener("scroll", reposition, true);
    const listen = setTimeout(() => document.addEventListener("mousedown", outside), 0);
    return () => {
      clearTimeout(listen);
      document.removeEventListener("mousedown", outside);
      window.removeEventListener("resize", reposition);
      window.removeEventListener("scroll", reposition, true);
    };
  }, [open, close]);

  function signIn(event: React.MouseEvent) {
    event.preventDefault();
    onRequestSignIn?.();
  }

  const source = currentSourceLanguage || (availableLanguages?.length ? undefined : 'en');
  const current = selectedLanguage || source || 'en';
  const active = activeTab === "transcript";
  const tab = active
    ? { background: "bg-neutral-100", text: "text-foreground hover:bg-neutral-100" }
    : { background: "hover:bg-white/50", text: "text-muted-foreground hover:text-foreground hover:bg-transparent" };

  return (
    <>
      <div
        ref={containerRef}
        className={cn("flex items-center gap-0 rounded-2xl w-full", tab.background)}
        onMouseEnter={cancelDelay}
        onMouseLeave={event => { if (open) leave(event); }}
      >
        <Button
          variant="ghost"
          size="sm"
          onClick={() => onTabSwitch("transcript")}
          className={cn(
            "flex-1 justify-center gap-2", showMenu ? "rounded-l-2xl rounded-r-none" : "rounded-2xl",
            "border-0", tab.text
          )}
        >
          <Languages className="h-4 w-4" />
          Transcript
        </Button>
        {showMenu && (
          <Button
            ref={chevronRef}
            aria-label="Transcript language"
            aria-expanded={open}
            variant="ghost"
            size="sm"
            onMouseEnter={hover}
            onMouseLeave={cancelDelay}
            onClick={() => { cancelDelay(); setOpen(!open); }}
            className={cn("rounded-r-2xl rounded-l-none border-0 !pl-0", tab.text)}
          >
            <ChevronDown
              className="h-3 w-3 opacity-50"
              style={{
                transform: open ? "rotate(180deg)" : "rotate(0deg)",
                transition: "transform 200ms cubic-bezier(0.4, 0, 0.2, 1)",
              }}
            />
          </Button>
        )}
      </div>

      {open && createPortal(
        <div
          ref={menuRef}
          className="fixed z-50 w-[260px] rounded-2xl border bg-popover p-0 text-popover-foreground shadow-md outline-none animate-in fade-in-0 zoom-in-95"
          style={position}
          onMouseEnter={cancelDelay}
          onMouseLeave={() => leave()}
        >
          {!isAuthenticated && (
            <div className="px-3 py-2 border-b">
              <div className="text-xs font-medium">Sign in to translate</div>
              <div className="mt-1 text-[11px] text-muted-foreground">
                Translate transcript and topics into 4 languages.
              </div>
              <Button
                size="sm"
                className="mt-2 h-7 text-xs w-full"
                onClick={signIn}
              >
                Sign in
              </Button>
            </div>
          )}
          <div className="px-2 py-1.5">
            <div className="relative">
              <Search className="absolute left-2 top-2 h-3.5 w-3.5 text-muted-foreground" />
              <Input
                placeholder="Search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-7 pl-7 text-xs"
              />
            </div>
          </div>
          <div className="max-h-[300px] overflow-y-auto">
            {languageOptions(search, availableLanguages, source).map(lang => {
              const isActive = lang.code === current;
              const disabled = !isAuthenticated && !lang.isNative;
              return (
                <div
                  key={lang.code}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isActive}
                  onKeyDown={event => {
                    if (event.key !== "Enter" && event.key !== " ") return;
                    event.preventDefault();
                    event.currentTarget.click();
                  }}
                  className={cn(
                    "relative flex cursor-pointer select-none items-center rounded-sm px-2 py-1.5 text-xs outline-none transition-colors hover:bg-accent hover:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50",
                    disabled && "opacity-50"
                  )}
                  onClick={event => {
                    if (disabled) return signIn(event);
                    if (isActive && !selectedLanguage) return;
                    onLanguageChange?.(isActive || lang.code === source ? null : lang.code);
                    if (!active) onTabSwitch("transcript");
                    close();
                  }}
                >
                  <div className="flex items-center justify-between w-full">
                    <div>
                      <div className="flex items-center gap-1.5">
                        <span className="font-medium">{lang.nativeName}</span>
                        {lang.isNative ? (
                          <span className="inline-flex items-center rounded-full border border-green-200 bg-green-50 px-1.5 py-0.5 text-[9px] font-medium text-green-700">
                            Original
                          </span>
                        ) : (
                          <span className="inline-flex items-center rounded-full border border-blue-100 bg-blue-50 px-1.5 py-0.5 text-[9px] font-medium text-blue-700">
                            <Sparkles className="mr-0.5 h-2 w-2" />
                            AI
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-muted-foreground">{lang.name}</div>
                    </div>
                    {isActive ? (
                      <CheckCircle2 className="w-4 h-4 text-foreground fill-background" />
                    ) : (
                      <Circle className="w-4 h-4 text-muted-foreground/30" />
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
