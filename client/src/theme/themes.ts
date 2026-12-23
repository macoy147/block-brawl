import { PIECE_COLORS, type PieceType } from "@block-brawl/shared";

export type ThemeId = "obsidian" | "skyline" | "pop-ink" | "synth-grid" | "pocket-mono";
export type BlockStyle = "flat" | "skyline" | "pop-ink" | "synth" | "pocket";

export const DEFAULT_THEME_ID: ThemeId = "obsidian";

export const THEME_ORDER: readonly ThemeId[] = [
  "obsidian",
  "skyline",
  "pop-ink",
  "synth-grid",
  "pocket-mono",
] as const;

export interface ThemeCanvasPalette {
  bg: number;
  boardBg: number;
  gridColor: number;
  gridAlpha: number;
  borderColor: number;
  cardBg: number;
  cardCornerRadius: number;
  targetColor: number;
  incomingTargetColor: number;
  landingDefault: number;
  landingChaos: number;
  dividerColor: number;
  dividerAlpha: number;
  overlayDimColor: number;
  overlayDimAlpha: number;
  textPrimary: string;
  textMuted: string;
  textDim: string;
  textStats: string;
  accentText: string;
  goldText: string;
  dangerText: string;
  bannerBg: string;
  emoteBg: string;
  emoteText: string;
  place2Bg: string;
  place3Bg: string;
  placeOtherBg: string;
  placeText: string;
  elimSubBg: string;
  elimSubText: string;
  garbageTagBg: string;
  garbageTagText: string;
  clearNormalColor: number;
  clearSpecialColor: number;
  warningBg: number;
  warningBorder: number;
  inkColor: number;
  garbageBaseColor: number;
  pieces: Record<PieceType, string>;
}

export interface GameTheme {
  id: ThemeId;
  label: string;
  shortLabel: string;
  description: string;
  blockStyle: BlockStyle;
  isLight: boolean;
  swatches: [string, string, string, string];
  canvas: ThemeCanvasPalette;
}

export const THEMES: Record<ThemeId, GameTheme> = {
  obsidian: {
    id: "obsidian",
    label: "Obsidian Flat",
    shortLabel: "Obsidian",
    description: "Minimal dark slate with flat crisp blocks",
    blockStyle: "flat",
    isLight: false,
    swatches: ["#2ec4d6", "#a855f7", "#f2c14e", "#f43f5e"],
    canvas: {
      bg: 0x111317,
      boardBg: 0x16191f,
      gridColor: 0x222730,
      gridAlpha: 0.85,
      borderColor: 0x363d4b,
      cardBg: 0x181b21,
      cardCornerRadius: 6,
      targetColor: 0xf43f5e,
      incomingTargetColor: 0xf2c14e,
      landingDefault: 0x3b82f6,
      landingChaos: 0xf2c14e,
      dividerColor: 0x363d4b,
      dividerAlpha: 0.7,
      overlayDimColor: 0x000000,
      overlayDimAlpha: 0.48,
      textPrimary: "#eef1f5",
      textMuted: "#8b95a6",
      textDim: "#6b7280",
      textStats: "#cfd6e3",
      accentText: "#93c5fd",
      goldText: "#f2c14e",
      dangerText: "#f43f5e",
      bannerBg: "rgba(17,19,23,0.88)",
      emoteBg: "#f2c14e",
      emoteText: "#111317",
      place2Bg: "#cbd5e1",
      place3Bg: "#fb923c",
      placeOtherBg: "#fda4af",
      placeText: "#111317",
      elimSubBg: "rgba(17,19,23,0.84)",
      elimSubText: "#eef1f5",
      garbageTagBg: "rgba(17,19,23,0.58)",
      garbageTagText: "#ffffff",
      clearNormalColor: 0xeef1f5,
      clearSpecialColor: 0xf2c14e,
      warningBg: 0x16191f,
      warningBorder: 0x363d4b,
      inkColor: 0x111317,
      garbageBaseColor: 0x64748b,
      pieces: { ...PIECE_COLORS },
    },
  },

  skyline: {
    id: "skyline",
    label: "Pastel Skyline",
    shortLabel: "Skyline",
    description: "Morning sky backdrop with pastel apartment blocks",
    blockStyle: "skyline",
    isLight: true,
    swatches: ["#8f9ee0", "#b8a7e3", "#f6a5b5", "#9d6ea8"],
    canvas: {
      bg: 0xe0f1fc,
      boardBg: 0xf3f9fe,
      gridColor: 0xd0e4f2,
      gridAlpha: 0.85,
      borderColor: 0x9ab5d1,
      cardBg: 0xffffff,
      cardCornerRadius: 8,
      targetColor: 0xe05272,
      incomingTargetColor: 0xc98a18,
      landingDefault: 0x6e85cf,
      landingChaos: 0xc98a18,
      dividerColor: 0xa6bfd8,
      dividerAlpha: 0.75,
      overlayDimColor: 0x223047,
      overlayDimAlpha: 0.32,
      textPrimary: "#24324a",
      textMuted: "#5a6f8c",
      textDim: "#7c91ab",
      textStats: "#3b4f6e",
      accentText: "#4f66b8",
      goldText: "#b8790f",
      dangerText: "#c93b5b",
      bannerBg: "rgba(255,255,255,0.92)",
      emoteBg: "#f9d66d",
      emoteText: "#24324a",
      place2Bg: "#cbd8e8",
      place3Bg: "#f6b78a",
      placeOtherBg: "#f6a5b5",
      placeText: "#24324a",
      elimSubBg: "rgba(36,50,74,0.86)",
      elimSubText: "#f8fbff",
      garbageTagBg: "rgba(36,50,74,0.72)",
      garbageTagText: "#ffffff",
      clearNormalColor: 0xffffff,
      clearSpecialColor: 0xf6c453,
      warningBg: 0xe8f3fb,
      warningBorder: 0x9ab5d1,
      inkColor: 0x4b5c7a,
      garbageBaseColor: 0x8b9eb7,
      pieces: {
        I: "#7eb8df",
        O: "#f6d07a",
        T: "#b8a7e3",
        S: "#83cca9",
        Z: "#f498ab",
        J: "#7f92d6",
        L: "#f3ad8b",
      },
    },
  },

  "pop-ink": {
    id: "pop-ink",
    label: "Pop Ink",
    shortLabel: "Pop Ink",
    description: "Crisp paper, bold ink outlines, pixel faces & speed trails",
    blockStyle: "pop-ink",
    isLight: true,
    swatches: ["#2cb8ff", "#ffcb19", "#34d058", "#ff4747"],
    canvas: {
      bg: 0xfafaf5,
      boardBg: 0xffffff,
      gridColor: 0xe7e5df,
      gridAlpha: 0.9,
      borderColor: 0x18181b,
      cardBg: 0xffffff,
      cardCornerRadius: 6,
      targetColor: 0xe11d48,
      incomingTargetColor: 0xd97706,
      landingDefault: 0x18181b,
      landingChaos: 0xd97706,
      dividerColor: 0x18181b,
      dividerAlpha: 0.2,
      overlayDimColor: 0x18181b,
      overlayDimAlpha: 0.42,
      textPrimary: "#18181b",
      textMuted: "#52525b",
      textDim: "#71717a",
      textStats: "#27272a",
      accentText: "#0284c7",
      goldText: "#b45309",
      dangerText: "#e11d48",
      bannerBg: "rgba(255,255,255,0.95)",
      emoteBg: "#ffcb19",
      emoteText: "#18181b",
      place2Bg: "#d4d4d8",
      place3Bg: "#fb923c",
      placeOtherBg: "#fda4af",
      placeText: "#18181b",
      elimSubBg: "rgba(24,24,27,0.9)",
      elimSubText: "#fafafa",
      garbageTagBg: "rgba(24,24,27,0.8)",
      garbageTagText: "#ffffff",
      clearNormalColor: 0xffcb19,
      clearSpecialColor: 0xff4747,
      warningBg: 0xf4f4ef,
      warningBorder: 0x18181b,
      inkColor: 0x18181b,
      garbageBaseColor: 0x71717a,
      pieces: {
        I: "#2cb8ff",
        O: "#ffcb19",
        T: "#a855f7",
        S: "#34d058",
        Z: "#ff4747",
        J: "#3b82f6",
        L: "#ff8c1a",
      },
    },
  },

  "synth-grid": {
    id: "synth-grid",
    label: "Midnight Synth",
    shortLabel: "Synth",
    description: "Deep indigo arcade grid with glowing neon outlines",
    blockStyle: "synth",
    isLight: false,
    swatches: ["#00e5ff", "#e879f9", "#facc15", "#ff3b8d"],
    canvas: {
      bg: 0x0a0817,
      boardBg: 0x100c24,
      gridColor: 0x261d4a,
      gridAlpha: 0.78,
      borderColor: 0x5c3dc4,
      cardBg: 0x140f2d,
      cardCornerRadius: 6,
      targetColor: 0xff3b8d,
      incomingTargetColor: 0xfacc15,
      landingDefault: 0x00e5ff,
      landingChaos: 0xfacc15,
      dividerColor: 0x6d3df5,
      dividerAlpha: 0.55,
      overlayDimColor: 0x05030c,
      overlayDimAlpha: 0.56,
      textPrimary: "#f1eeff",
      textMuted: "#9b92c7",
      textDim: "#6f659c",
      textStats: "#cfc8f5",
      accentText: "#38e8ff",
      goldText: "#facc15",
      dangerText: "#ff4f9e",
      bannerBg: "rgba(16,12,36,0.92)",
      emoteBg: "#facc15",
      emoteText: "#0a0817",
      place2Bg: "#c4b5fd",
      place3Bg: "#fb923c",
      placeOtherBg: "#ff66ad",
      placeText: "#0a0817",
      elimSubBg: "rgba(10,8,23,0.9)",
      elimSubText: "#f1eeff",
      garbageTagBg: "rgba(10,8,23,0.72)",
      garbageTagText: "#f1eeff",
      clearNormalColor: 0x38e8ff,
      clearSpecialColor: 0xff3b8d,
      warningBg: 0x100c24,
      warningBorder: 0x5c3dc4,
      inkColor: 0x070512,
      garbageBaseColor: 0x6b6399,
      pieces: {
        I: "#00e5ff",
        O: "#facc15",
        T: "#e879f9",
        S: "#22ff99",
        Z: "#ff3b8d",
        J: "#60a5fa",
        L: "#ff922b",
      },
    },
  },

  "pocket-mono": {
    id: "pocket-mono",
    label: "Pocket Retro",
    shortLabel: "Pocket",
    description: "Warm handheld LCD sage screen with sharp pixel-step blocks",
    blockStyle: "pocket",
    isLight: true,
    swatches: ["#304224", "#4d6138", "#748653", "#a2b07c"],
    canvas: {
      bg: 0xc6d0a4,
      boardBg: 0xd3dcb4,
      gridColor: 0xb0bc8a,
      gridAlpha: 0.72,
      borderColor: 0x1c2a17,
      cardBg: 0xbfc99c,
      cardCornerRadius: 2,
      targetColor: 0x6e2b21,
      incomingTargetColor: 0x57481c,
      landingDefault: 0x1c2a17,
      landingChaos: 0x57481c,
      dividerColor: 0x1c2a17,
      dividerAlpha: 0.45,
      overlayDimColor: 0x1c2a17,
      overlayDimAlpha: 0.44,
      textPrimary: "#1c2a17",
      textMuted: "#3f4f32",
      textDim: "#5d6c4b",
      textStats: "#26361f",
      accentText: "#1c2a17",
      goldText: "#4f3f11",
      dangerText: "#6e2b21",
      bannerBg: "rgba(211,220,180,0.95)",
      emoteBg: "#1c2a17",
      emoteText: "#d3dcb4",
      place2Bg: "#8f9e6f",
      place3Bg: "#7f6841",
      placeOtherBg: "#8f4e43",
      placeText: "#f2f5e6",
      elimSubBg: "rgba(28,42,23,0.92)",
      elimSubText: "#d3dcb4",
      garbageTagBg: "rgba(28,42,23,0.82)",
      garbageTagText: "#e8edd4",
      clearNormalColor: 0x1c2a17,
      clearSpecialColor: 0x3b4f2b,
      warningBg: 0xbfc99c,
      warningBorder: 0x1c2a17,
      inkColor: 0x1c2a17,
      garbageBaseColor: 0x65744a,
      pieces: {
        I: "#486043",
        O: "#88914f",
        T: "#3c4b31",
        S: "#607747",
        Z: "#744e3c",
        J: "#33473a",
        L: "#6f643c",
      },
    },
  },
};

export function resolveThemeId(raw: string | null | undefined): ThemeId {
  if (raw && raw in THEMES) {
    return raw as ThemeId;
  }
  return DEFAULT_THEME_ID;
}

export function getTheme(id: ThemeId | string | null | undefined): GameTheme {
  return THEMES[resolveThemeId(id)];
}

export function themeBgCss(theme: GameTheme): string {
  return `#${theme.canvas.bg.toString(16).padStart(6, "0")}`;
}
