import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import {
  getDict,
  loadLocale,
  saveLocale,
  type Locale,
} from "./nodeCatalog";
import { getUiMessages } from "./messages";

type I18nValue = {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: ReturnType<typeof getDict>;
  ui: ReturnType<typeof getUiMessages>;
};

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider(props: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(() => loadLocale());
  const setLocale = useCallback((l: Locale) => {
    saveLocale(l);
    setLocaleState(l);
  }, []);
  useEffect(() => {
    window.xinhuoDesktop?.setLocale?.(locale);
    document.documentElement.lang = locale === "zh" ? "zh-CN" : "en";
  }, [locale]);
  const value = useMemo(
    () => ({ locale, setLocale, t: getDict(locale), ui: getUiMessages(locale) }),
    [locale, setLocale],
  );
  return (
    <I18nContext.Provider value={value}>{props.children}</I18nContext.Provider>
  );
}

declare global {
  interface Window {
    xinhuoDesktop?: {
      currentWorkspace?: () => Promise<string>;
      setLocale?: (locale: Locale) => void;
      workspaceFile?: (path: string) => Promise<import("../components/WorkspaceFileReference").WorkspaceFileInfo | null>;
      openWorkspaceFile?: (path: string) => Promise<void>;
      revealWorkspaceFile?: (path: string) => Promise<void>;
    };
  }
}

export function useI18n(): I18nValue {
  const ctx = useContext(I18nContext);
  if (!ctx) throw new Error("useI18n outside I18nProvider");
  return ctx;
}
