import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  DEFAULT_KEYBINDINGS,
  KeybindingsManager,
  formatKeyCode,
  isReservedKeyCode,
} from "../input/Keybindings.js";

function createMemoryStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      store.set(k, String(v));
    },
    removeItem: (k: string) => {
      store.delete(k);
    },
    clear: () => {
      store.clear();
    },
  };
}

describe("KeybindingsManager", () => {
  beforeEach(() => {
    const storage = createMemoryStorage();
    vi.stubGlobal("localStorage", storage);
  });

  it("loads defaults and formats key codes cleanly", () => {
    const kb = new KeybindingsManager();
    expect(kb.getActionCode("hold")).toBe(DEFAULT_KEYBINDINGS.actions.hold);
    expect(kb.getSoundboardCode(0)).toBe("Digit1");
    expect(kb.getSoundboardCode(9)).toBe("Digit0");
    expect(formatKeyCode("KeyC")).toBe("C");
    expect(formatKeyCode("Digit1")).toBe("1");
    expect(formatKeyCode("Numpad7")).toBe("Num 7");
    expect(formatKeyCode("ShiftLeft")).toBe("L-Shift");
    expect(formatKeyCode("Space")).toBe("Space");
  });

  it("persists rebinds across instances and rejects reserved keys", () => {
    const kb1 = new KeybindingsManager();
    expect(isReservedKeyCode("ArrowLeft")).toBe(true);
    expect(isReservedKeyCode("Escape")).toBe(true);
    expect(isReservedKeyCode("F5")).toBe(true);
    expect(kb1.rebindAction("hold", "ArrowLeft").ok).toBe(false);
    expect(kb1.rebindSoundboardSlot(0, "Escape").ok).toBe(false);

    const res = kb1.rebindAction("hold", "KeyH");
    expect(res.ok).toBe(true);
    expect(res.swappedWith).toBeUndefined();

    const kb2 = new KeybindingsManager();
    expect(kb2.getActionCode("hold")).toBe("KeyH");
    expect(kb2.resolveAction("KeyH")).toBe("hold");
  });

  it("swaps keys automatically on collision (action<->action, action<->soundboard, slot<->slot)", () => {
    const kb = new KeybindingsManager();

    // action <-> action: Hold (KeyC) takes Hard Drop (Space)
    const r1 = kb.rebindAction("hold", "Space");
    expect(r1.ok).toBe(true);
    expect(r1.swappedWith).toBe("Hard Drop");
    expect(kb.getActionCode("hold")).toBe("Space");
    expect(kb.getActionCode("hardDrop")).toBe("KeyC");

    // action <-> soundboard: Sound 1 (Digit1) takes Hold (Space)
    const r2 = kb.rebindSoundboardSlot(0, "Space");
    expect(r2.ok).toBe(true);
    expect(r2.swappedWith).toBe("Hold Piece");
    expect(kb.getSoundboardCode(0)).toBe("Space");
    expect(kb.getActionCode("hold")).toBe("Digit1");

    // slot <-> slot: Sound 2 (Digit2) takes Sound 1 (Space)
    const r3 = kb.rebindSoundboardSlot(1, "Space");
    expect(r3.ok).toBe(true);
    expect(r3.swappedWith).toBe("Sound 1");
    expect(kb.getSoundboardCode(1)).toBe("Space");
    expect(kb.getSoundboardCode(0)).toBe("Digit2");
  });

  it("keeps default aliases active only while defaults are untouched and free", () => {
    const kb = new KeybindingsManager();
    expect(kb.resolveAction("ShiftLeft")).toBe("hold");
    expect(kb.resolveAction("ControlLeft")).toBe("rotateCcw");
    expect(kb.resolveAction("KeyF")).toBe("usePowerUp");
    expect(kb.resolveSoundboardSlot("Numpad1")).toBe(0);

    // Rebinding Hold away from KeyC disables ShiftLeft alias
    kb.rebindAction("hold", "KeyH");
    expect(kb.resolveAction("ShiftLeft")).toBeNull();

    // Binding Numpad1 to Hard Drop overrides Numpad1 soundboard convenience
    kb.rebindAction("hardDrop", "Numpad1");
    expect(kb.resolveSoundboardSlot("Numpad1")).toBeNull();
    expect(kb.resolveAction("Numpad1")).toBe("hardDrop");
  });

  it("resets all bindings back to defaults", () => {
    const kb = new KeybindingsManager();
    kb.rebindAction("hold", "KeyF");
    kb.rebindSoundboardSlot(0, "KeyG");
    kb.resetDefaults();
    expect(kb.getActionCode("hold")).toBe("KeyC");
    expect(kb.getSoundboardCode(0)).toBe("Digit1");
  });
});
