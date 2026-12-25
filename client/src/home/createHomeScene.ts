import { getTheme, type ThemeId } from "../theme/themes.js";
import { createObsidianScene } from "./scenes/obsidianScene.js";
import { createPocketScene } from "./scenes/pocketScene.js";
import { createPopInkScene } from "./scenes/popInkScene.js";
import { createSkylineScene } from "./scenes/skylineScene.js";
import { createSynthScene } from "./scenes/synthScene.js";
import type { HomeScene, OffscreenFactory } from "./types.js";

export function createHomeScene(themeId: ThemeId, makeOffscreen: OffscreenFactory): HomeScene {
  const theme = getTheme(themeId);
  switch (theme.id) {
    case "skyline":
      return createSkylineScene(theme, makeOffscreen);
    case "pop-ink":
      return createPopInkScene(theme, makeOffscreen);
    case "synth-grid":
      return createSynthScene(theme, makeOffscreen);
    case "pocket-mono":
      return createPocketScene(theme, makeOffscreen);
    case "obsidian":
    default:
      return createObsidianScene(theme, makeOffscreen);
  }
}
