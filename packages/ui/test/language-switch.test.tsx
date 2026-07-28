import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { I18nProvider } from "../src/i18n/I18nContext";
import { LanguageSwitch } from "../src/components/LanguageSwitch";

describe("LanguageSwitch", () => {
  beforeEach(() => localStorage.setItem("xinhuo.locale", "zh"));
  afterEach(cleanup);

  it("uses a two-option segmented control and switches the document language", () => {
    render(
      <I18nProvider>
        <LanguageSwitch />
      </I18nProvider>,
    );

    expect(screen.getByRole("button", { name: "中文" }).getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "EN" }));
    expect(document.documentElement.lang).toBe("en");
    expect(localStorage.getItem("xinhuo.locale")).toBe("en");
  });
});
