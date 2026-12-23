import { describe, expect, it } from "vitest";
import { PIECE_TYPES, SevenBagSequence } from "../index.js";

describe("SevenBagSequence", () => {
  it("contains all 7 piece types exactly once in every bag of 7", () => {
    const bag = new SevenBagSequence(123456);
    for (let b = 0; b < 30; b++) {
      const slice = bag.peek(b * 7, 7);
      expect(new Set(slice)).toEqual(new Set(PIECE_TYPES));
    }
  });

  it("produces identical piece orders for the same seed", () => {
    const a = new SevenBagSequence(987654321);
    const b = new SevenBagSequence(987654321);
    expect(a.peek(0, 70)).toEqual(b.peek(0, 70));
  });

  it("produces different orders for different seeds", () => {
    const a = new SevenBagSequence(1);
    const b = new SevenBagSequence(2);
    expect(a.peek(0, 21)).not.toEqual(b.peek(0, 21));
  });
});
