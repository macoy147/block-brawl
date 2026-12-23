import { describe, expect, it } from "vitest";
import { formatOrdinal } from "../index.js";

describe("formatOrdinal", () => {
  it("formats positive integer rankings cleanly including teens and 20s", () => {
    expect(formatOrdinal(0)).toBe("-");
    expect(formatOrdinal(-1)).toBe("-");
    expect(formatOrdinal(1.5)).toBe("-");
    expect(formatOrdinal(1)).toBe("1st");
    expect(formatOrdinal(2)).toBe("2nd");
    expect(formatOrdinal(3)).toBe("3rd");
    expect(formatOrdinal(4)).toBe("4th");
    expect(formatOrdinal(8)).toBe("8th");
    expect(formatOrdinal(11)).toBe("11th");
    expect(formatOrdinal(12)).toBe("12th");
    expect(formatOrdinal(13)).toBe("13th");
    expect(formatOrdinal(21)).toBe("21st");
    expect(formatOrdinal(22)).toBe("22nd");
    expect(formatOrdinal(23)).toBe("23rd");
  });
});
