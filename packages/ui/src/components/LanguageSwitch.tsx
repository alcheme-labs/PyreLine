import { useI18n } from "../i18n/I18nContext";

export function LanguageSwitch() {
  const { locale, setLocale, ui } = useI18n();

  return (
    <div
      className="language-switch"
      role="group"
      aria-label={ui.app.language}
    >
      <button
        type="button"
        className={locale === "zh" ? "active" : ""}
        aria-pressed={locale === "zh"}
        onClick={() => setLocale("zh")}
      >
        {ui.canvasView.chinese}
      </button>
      <button
        type="button"
        className={locale === "en" ? "active" : ""}
        aria-pressed={locale === "en"}
        onClick={() => setLocale("en")}
      >
        EN
      </button>
    </div>
  );
}
