export const SUPPORTED_LANGUAGES = [
  { code: 'en', name: 'English', nativeName: 'English' },
  { code: 'zh-CN', name: 'Simplified Chinese', nativeName: '简体中文' },
  { code: 'ja', name: 'Japanese', nativeName: '日本語' },
  { code: 'es', name: 'Spanish', nativeName: 'Español' }
] as const;

export function getLanguageName(code?: string | null): string {
  if (!code) return 'English';
  const language = SUPPORTED_LANGUAGES.find(lang => lang.code === code);
  if (language) return language.name;

  try {
    const name = new Intl.DisplayNames(['en'], { type: 'language' }).of(code);
    if (name && name !== code) return name;
  } catch {
    // An unrecognized caption track can use a nonstandard language code.
  }
  return code.toUpperCase();
}
