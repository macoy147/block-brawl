import { STORAGE_KEYS, readLocal, writeLocal } from "../utils/storage.js";

export type ActionBindId =
  | "hold"
  | "hardDrop"
  | "rotateCw"
  | "rotateCcw"
  | "usePowerUp"
  | "swapOffer"
  | "cycleTarget"
  | "ptt";

export const ACTION_BIND_ORDER: readonly ActionBindId[] = [
  "hold",
  "hardDrop",
  "rotateCw",
  "rotateCcw",
  "usePowerUp",
  "swapOffer",
  "cycleTarget",
  "ptt",
] as const;

export const ACTION_BIND_LABELS: Record<ActionBindId, string> = {
  hold: "Hold Piece",
  hardDrop: "Hard Drop",
  rotateCw: "Rotate Right",
  rotateCcw: "Rotate Left",
  usePowerUp: "Use Item",
  swapOffer: "Swap Item",
  cycleTarget: "Switch Target",
  ptt: "Push-to-Talk",
};

export interface KeybindingsConfig {
  actions: Record<ActionBindId, string>;
  soundboard: string[]; // length 10
}

export const DEFAULT_KEYBINDINGS: KeybindingsConfig = {
  actions: {
    hold: "KeyC",
    hardDrop: "Space",
    rotateCw: "KeyX",
    rotateCcw: "KeyZ",
    usePowerUp: "KeyE",
    swapOffer: "KeyQ",
    cycleTarget: "Tab",
    ptt: "KeyV",
  },
  soundboard: [
    "Digit1",
    "Digit2",
    "Digit3",
    "Digit4",
    "Digit5",
    "Digit6",
    "Digit7",
    "Digit8",
    "Digit9",
    "Digit0",
  ],
};

export interface RebindResult {
  ok: boolean;
  code?: string;
  swappedWith?: string;
  error?: string;
}

const RESERVED_CODES = new Set<string>([
  "",
  "Escape",
  "ArrowLeft",
  "ArrowRight",
  "ArrowUp",
  "ArrowDown",
  "MetaLeft",
  "MetaRight",
  "ContextMenu",
  "Unidentified",
  "F1",
  "F2",
  "F3",
  "F4",
  "F5",
  "F6",
  "F7",
  "F8",
  "F9",
  "F10",
  "F11",
  "F12",
]);

export function isReservedKeyCode(code: string): boolean {
  return RESERVED_CODES.has(code);
}

const SPECIAL_KEY_LABELS: Record<string, string> = {
  Space: "Space",
  Tab: "Tab",
  ShiftLeft: "L-Shift",
  ShiftRight: "R-Shift",
  ControlLeft: "L-Ctrl",
  ControlRight: "R-Ctrl",
  AltLeft: "L-Alt",
  AltRight: "R-Alt",
  Backquote: "`",
  Minus: "-",
  Equal: "=",
  BracketLeft: "[",
  BracketRight: "]",
  Backslash: "\\",
  Semicolon: ";",
  Quote: "'",
  Comma: ",",
  Period: ".",
  Slash: "/",
  Enter: "Enter",
  NumpadEnter: "Num ↵",
  NumpadAdd: "Num +",
  NumpadSubtract: "Num -",
  NumpadMultiply: "Num *",
  NumpadDivide: "Num /",
  NumpadDecimal: "Num .",
  Backspace: "Bksp",
  CapsLock: "Caps",
  Delete: "Del",
  Insert: "Ins",
};

export function formatKeyCode(code: string): string {
  if (!code) return "?";
  if (SPECIAL_KEY_LABELS[code]) return SPECIAL_KEY_LABELS[code];
  if (code.startsWith("Key") && code.length === 4) return code.slice(3);
  if (code.startsWith("Digit") && code.length === 6) return code.slice(5);
  if (code.startsWith("Numpad") && code.length === 7) return `Num ${code.slice(6)}`;
  return code;
}

function cloneDefaultConfig(): KeybindingsConfig {
  return {
    actions: { ...DEFAULT_KEYBINDINGS.actions },
    soundboard: [...DEFAULT_KEYBINDINGS.soundboard],
  };
}

export class KeybindingsManager {
  private config: KeybindingsConfig;

  constructor() {
    this.config = this.load();
  }

  private load(): KeybindingsConfig {
    const fallback = cloneDefaultConfig();
    const raw = readLocal(STORAGE_KEYS.KEYBINDINGS);
    if (!raw) return fallback;

    try {
      const parsed = JSON.parse(raw) as Partial<KeybindingsConfig> | null;
      if (!parsed || typeof parsed !== "object") return fallback;

      const next = cloneDefaultConfig();
      const used = new Set<string>();

      // Apply valid non-colliding action bindings first
      for (const id of ACTION_BIND_ORDER) {
        const candidate = parsed.actions?.[id];
        if (typeof candidate === "string" && !isReservedKeyCode(candidate) && !used.has(candidate)) {
          next.actions[id] = candidate;
          used.add(candidate);
        } else if (!used.has(fallback.actions[id])) {
          next.actions[id] = fallback.actions[id];
          used.add(fallback.actions[id]);
        }
      }

      // Apply valid non-colliding soundboard bindings
      for (let i = 0; i < 10; i++) {
        const candidate = Array.isArray(parsed.soundboard) ? parsed.soundboard[i] : undefined;
        if (typeof candidate === "string" && !isReservedKeyCode(candidate) && !used.has(candidate)) {
          next.soundboard[i] = candidate;
          used.add(candidate);
        } else if (!used.has(fallback.soundboard[i])) {
          next.soundboard[i] = fallback.soundboard[i];
          used.add(fallback.soundboard[i]);
        } else {
          next.soundboard[i] = "";
        }
      }

      // Fill any empty slots left after conflict resolution with unused defaults
      const allDefaults = [...Object.values(fallback.actions), ...fallback.soundboard];
      for (let i = 0; i < 10; i++) {
        if (next.soundboard[i]) continue;
        const spare = allDefaults.find((c) => !used.has(c));
        if (spare) {
          next.soundboard[i] = spare;
          used.add(spare);
        }
      }

      return next;
    } catch {
      return fallback;
    }
  }

  private save(): void {
    writeLocal(STORAGE_KEYS.KEYBINDINGS, JSON.stringify(this.config));
  }

  getConfig(): KeybindingsConfig {
    return {
      actions: { ...this.config.actions },
      soundboard: [...this.config.soundboard],
    };
  }

  getActionCode(id: ActionBindId): string {
    return this.config.actions[id];
  }

  getActionLabel(id: ActionBindId): string {
    return formatKeyCode(this.config.actions[id]);
  }

  getSoundboardCode(slotIndex: number): string {
    return this.config.soundboard[slotIndex] ?? "";
  }

  getSoundboardLabel(slotIndex: number): string {
    return formatKeyCode(this.getSoundboardCode(slotIndex));
  }

  isCodeAssigned(code: string): boolean {
    for (const id of ACTION_BIND_ORDER) {
      if (this.config.actions[id] === code) return true;
    }
    return this.config.soundboard.includes(code);
  }

  rebindAction(id: ActionBindId, newCode: string): RebindResult {
    if (isReservedKeyCode(newCode)) {
      return { ok: false, error: "Arrow keys and system keys are reserved." };
    }
    const oldCode = this.config.actions[id];
    if (oldCode === newCode) {
      return { ok: true, code: newCode };
    }

    let swappedWith: string | undefined;
    for (const otherId of ACTION_BIND_ORDER) {
      if (otherId !== id && this.config.actions[otherId] === newCode) {
        this.config.actions[otherId] = oldCode;
        swappedWith = ACTION_BIND_LABELS[otherId];
        break;
      }
    }
    if (!swappedWith) {
      const otherSlot = this.config.soundboard.indexOf(newCode);
      if (otherSlot !== -1) {
        this.config.soundboard[otherSlot] = oldCode;
        swappedWith = `Sound ${otherSlot + 1}`;
      }
    }

    this.config.actions[id] = newCode;
    this.save();
    return { ok: true, code: newCode, swappedWith };
  }

  rebindSoundboardSlot(slotIndex: number, newCode: string): RebindResult {
    if (slotIndex < 0 || slotIndex >= this.config.soundboard.length) {
      return { ok: false, error: "Invalid soundboard slot." };
    }
    if (isReservedKeyCode(newCode)) {
      return { ok: false, error: "Arrow keys and system keys are reserved." };
    }
    const oldCode = this.config.soundboard[slotIndex];
    if (oldCode === newCode) {
      return { ok: true, code: newCode };
    }

    let swappedWith: string | undefined;
    const otherSlot = this.config.soundboard.indexOf(newCode);
    if (otherSlot !== -1 && otherSlot !== slotIndex) {
      this.config.soundboard[otherSlot] = oldCode;
      swappedWith = `Sound ${otherSlot + 1}`;
    } else {
      for (const otherId of ACTION_BIND_ORDER) {
        if (this.config.actions[otherId] === newCode) {
          this.config.actions[otherId] = oldCode;
          swappedWith = ACTION_BIND_LABELS[otherId];
          break;
        }
      }
    }

    this.config.soundboard[slotIndex] = newCode;
    this.save();
    return { ok: true, code: newCode, swappedWith };
  }

  resetDefaults(): void {
    this.config = cloneDefaultConfig();
    this.save();
  }

  resolveSoundboardSlot(code: string): number | null {
    const exact = this.config.soundboard.indexOf(code);
    if (exact !== -1) return exact;

    // Convenience: keep Numpad 1–0 working for any slot still bound to Digit 1–0
    if (code.startsWith("Numpad") && code.length === 7 && !this.isCodeAssigned(code)) {
      const digit = code.slice(6);
      if (digit >= "0" && digit <= "9") {
        const digitCode = `Digit${digit}`;
        const slot = this.config.soundboard.indexOf(digitCode);
        if (slot !== -1) return slot;
      }
    }
    return null;
  }

  resolveAction(code: string): ActionBindId | null {
    for (const id of ACTION_BIND_ORDER) {
      if (this.config.actions[id] === code) return id;
    }

    // Backward-compatible default aliases ONLY while default key is untouched and alias is free
    if (!this.isCodeAssigned(code)) {
      if (
        (code === "ShiftLeft" || code === "ShiftRight") &&
        this.config.actions.hold === DEFAULT_KEYBINDINGS.actions.hold
      ) {
        return "hold";
      }
      if (
        (code === "ControlLeft" || code === "ControlRight") &&
        this.config.actions.rotateCcw === DEFAULT_KEYBINDINGS.actions.rotateCcw
      ) {
        return "rotateCcw";
      }
      if (
        code === "KeyF" &&
        this.config.actions.usePowerUp === DEFAULT_KEYBINDINGS.actions.usePowerUp
      ) {
        return "usePowerUp";
      }
    }

    return null;
  }
}
