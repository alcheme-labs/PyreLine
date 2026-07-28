import { describe, expect, it } from "vitest";
import { desktopMessages } from "../src/i18n.js";

describe("desktop product copy", () => {
  it("uses PYRELINE in native Chinese and English messages", () => {
    expect(desktopMessages("zh").chooseTitle).toContain("PYRELINE");
    expect(desktopMessages("zh").quit).toContain("PYRELINE");
    expect(desktopMessages("en").chooseTitle).toContain("PYRELINE");
    expect(desktopMessages("en").quit).toContain("PYRELINE");
  });
});
