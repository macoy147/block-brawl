import Phaser from "phaser";
import QRCode from "qrcode";
import {
  ATTACK_MODES,
  ATTACK_MODE_LABELS,
  CHAOS_SHIFT_INTERVAL_MS,
  DIFFICULTIES,
  DIFFICULTY_ORDER,
  EMOTES,
  FLOW_DIRECTIONS,
  FLOW_DIRECTION_INFO,
  FLOW_MODES,
  FLOW_MODE_LABELS,
  FLOW_PICK_DURATION_MS,
  MAPS,
  MAP_ORDER,
  MAX_SOUNDBOARD_SLOTS,
  PLAYER_COLORS,
  POWERUPS,
  SOUNDBOARD_CLIPS,
  SOUNDBOARD_PRESETS,
  VIDEO_PREF_NONE,
  VIDEO_PREF_RANDOM,
  formatOrdinal,
  getTouchLabelsForFlow,
  isPowerUpId,
  normalizeRoomCode,
  normalizeSyncCode,
  sanitizeNickname,
  type AttackBannerMessage,
  type AttackMode,
  type CustomAudioClip,
  type DifficultyId,
  type FlowDirection,
  type FlowMode,
  type ItemSpawnMessage,
  type LeaderboardResponse,
  type LeaderboardScoreEntry,
  type LeaderboardTab,
  type LeaderboardWinsEntry,
  type MapId,
  type MatchShowcaseMessage,
  type MediaCatalog,
  type PlayerKickedMessage,
  type PlayerStateView,
  type PowerUpEventMessage,
  type PowerUpId,
  type RoomStateView,
  type SoundboardClipId,
  type SoundboardPlayMessage,
  type VideoClip,
  type VoiceSignalRelayMessage,
} from "@block-brawl/shared";
import { AudioManager } from "./audio/AudioManager.js";
import { VoiceManager, type VoiceMode, type VoiceUiSnapshot } from "./audio/VoiceManager.js";
import { MatchScene } from "./game/MatchScene.js";
import { HomeBackground } from "./home/HomeBackground.js";
import {
  ACTION_BIND_LABELS,
  ACTION_BIND_ORDER,
  KeybindingsManager,
  type ActionBindId,
} from "./input/Keybindings.js";
import { VideoShowcaseController } from "./media/VideoShowcaseController.js";
import { NetworkClient, formatJoinError } from "./network/NetworkClient.js";
import {
  THEMES,
  THEME_ORDER,
  getTheme,
  resolveThemeId,
  themeBgCss,
  type ThemeId,
} from "./theme/themes.js";
import {
  STORAGE_KEYS,
  getClientKey,
  readLocal,
  regenerateClientKey,
  setClientKey,
  writeLocal,
} from "./utils/storage.js";
import "./styles.css";

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function setBtnLabel(btn: HTMLElement, text: string): void {
  const lbl = btn.querySelector<HTMLElement>(".btn-label");
  if (lbl) {
    lbl.textContent = text;
  } else {
    btn.textContent = text;
  }
}

function makeIconSvg(iconId: string, cls = "ico"): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", cls);
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
  use.setAttribute("href", `#${iconId}`);
  svg.appendChild(use);
  return svg;
}

function makePowerUpSvg(
  iconId: string,
  color?: string,
  cls = "ico ico-sm pu-svg-ico pu-glow",
): SVGSVGElement {
  const svg = makeIconSvg(iconId, cls);
  if (color) {
    svg.style.setProperty("--pu-color", color);
  }
  return svg;
}

function setSvgUseHref(svg: SVGSVGElement, iconId: string): void {
  const use = svg.querySelector("use");
  if (use) use.setAttribute("href", `#${iconId}`);
}

function makePlayerAvatar(name: string, colorIndex: number, small = false): HTMLSpanElement {
  const av = document.createElement("span");
  av.className = small ? "player-avatar is-sm" : "player-avatar";
  av.style.background = PLAYER_COLORS[colorIndex % PLAYER_COLORS.length];
  const initial = (name.trim()[0] || "?").toUpperCase();
  av.textContent = initial;
  av.setAttribute("aria-hidden", "true");
  return av;
}

function setHeroIcon(iconId: string): void {
  const use = resultsHeroIcon.querySelector("use");
  if (use) {
    use.setAttribute("href", `#${iconId}`);
  }
}

const screenHome = $<HTMLElement>("screen-home");
const screenLobby = $<HTMLElement>("screen-lobby");
const screenVoting = $<HTMLElement>("screen-voting");
const screenMatch = $<HTMLElement>("screen-match");
const screenResults = $<HTMLElement>("screen-results");

const inputNickname = $<HTMLInputElement>("input-nickname");
const nickSavedBadge = $<HTMLElement>("nick-saved-badge");
const inputRoomCode = $<HTMLInputElement>("input-room-code");
const btnCreate = $<HTMLButtonElement>("btn-create");
const btnSolo = $<HTMLButtonElement>("btn-solo");
const btnJoin = $<HTMLButtonElement>("btn-join");
const homeSyncBanner = $<HTMLElement>("home-sync-banner");
const homeError = $<HTMLElement>("home-error");

const lobbyRoomCode = $<HTMLElement>("lobby-room-code");
const btnCopyCode = $<HTMLButtonElement>("btn-copy-code");
const btnCopyLink = $<HTMLButtonElement>("btn-copy-link");
const btnReady = $<HTMLButtonElement>("btn-ready");
const btnLeave = $<HTMLButtonElement>("btn-leave");
const lobbyPlayerCount = $<HTMLElement>("lobby-player-count");
const lobbyPlayers = $<HTMLElement>("lobby-players");
const btnLobbyMic = $<HTMLButtonElement>("btn-lobby-mic");
const btnLobbyPtt = $<HTMLButtonElement>("btn-lobby-ptt");
const lobbyVoiceMode = $<HTMLElement>("lobby-voice-mode");
const btnLobbyMicLeave = $<HTMLButtonElement>("btn-lobby-mic-leave");
const lobbyVoiceError = $<HTMLElement>("lobby-voice-error");
const lobbyVideoSelect = $<HTMLSelectElement>("lobby-video-select");
const btnLobbyVideoPreview = $<HTMLButtonElement>("btn-lobby-video-preview");
const lobbyQr = $<HTMLImageElement>("lobby-qr");
const lobbyLanUrl = $<HTMLElement>("lobby-lan-url");
const lobbyLanNote = $<HTMLElement>("lobby-lan-note");

const votingTitle = $<HTMLElement>("voting-title");
const votingSubtitle = $<HTMLElement>("voting-subtitle");
const votingVoiceWrap = $<HTMLElement>("voting-voice-wrap");
const btnVotingMic = $<HTMLButtonElement>("btn-voting-mic");
const btnVotingPtt = $<HTMLButtonElement>("btn-voting-ptt");
const votingTimer = $<HTMLElement>("voting-timer");
const votingProgress = $<HTMLElement>("voting-progress");
const votingStatusBar = $<HTMLElement>("voting-status-bar");
const voteStatusMap = $<HTMLElement>("vote-status-map");
const voteStatusDiff = $<HTMLElement>("vote-status-diff");
const voteStatusMode = $<HTMLElement>("vote-status-mode");
const voteStatusFlow = $<HTMLElement>("vote-status-flow");
const voteMaps = $<HTMLElement>("vote-maps");
const voteDifficulties = $<HTMLElement>("vote-difficulties");
const voteModes = $<HTMLElement>("vote-modes");
const voteFlows = $<HTMLElement>("vote-flows");
const voteGroupMode = $<HTMLElement>("vote-group-mode");
const voteGroupBots = $<HTMLElement>("vote-group-bots");
const voteStatusBots = $<HTMLElement>("vote-status-bots");
const voteBotsContainer = $<HTMLElement>("vote-bots");
const voteGroupPowerUps = $<HTMLElement>("vote-group-powerups");
const voteStatusPowerUps = $<HTMLElement>("vote-status-powerups");
const votePowerUpsContainer = $<HTMLElement>("vote-powerups");
const votingGroupActions = $<HTMLElement>("voting-group-actions");
const btnVoteKeepPrev = $<HTMLButtonElement>("btn-vote-keep-prev");
const votingSoloActions = $<HTMLElement>("voting-solo-actions");
const btnVoteStart = $<HTMLButtonElement>("btn-vote-start");
const btnVoteLeave = $<HTMLButtonElement>("btn-vote-leave");

const matchMetaPill = $<HTMLElement>("match-meta-pill");
const matchAlivePill = $<HTMLElement>("match-alive-pill");
const chaosTimerPill = $<HTMLElement>("chaos-timer-pill");
const matchPowerUpBar = $<HTMLElement>("match-powerup-bar");
const powerUpAmpBadge = $<HTMLElement>("powerup-amp-badge");
const btnUsePowerUp = $<HTMLButtonElement>("btn-use-powerup");
const powerUpHeldSvg = document.getElementById("powerup-held-svg") as unknown as SVGSVGElement;
const powerUpHeldName = $<HTMLElement>("powerup-held-name");
const powerUpOfferPill = $<HTMLElement>("powerup-offer-pill");
const powerUpOfferLabel = $<HTMLElement>("powerup-offer-label");
const btnOfferSwap = $<HTMLButtonElement>("btn-offer-swap");
const btnOfferKeep = $<HTMLButtonElement>("btn-offer-keep");
const activeEffectsStrip = $<HTMLElement>("active-effects-strip");
const attackBanner = $<HTMLElement>("attack-banner");
const sbFeed = $<HTMLElement>("soundboard-feed");
const btnHomeSettings = $<HTMLButtonElement>("btn-home-settings");
const btnHomeLeaderboards = $<HTMLButtonElement>("btn-home-leaderboards");
const btnLobbySettings = $<HTMLButtonElement>("btn-lobby-settings");
const btnLobbyLeaderboards = $<HTMLButtonElement>("btn-lobby-leaderboards");
const btnResultsLeaderboards = $<HTMLButtonElement>("btn-results-leaderboards");
const btnMatchSettings = $<HTMLButtonElement>("btn-match-settings");
const homeThemeBar = $<HTMLElement>("home-theme-bar");
const themePickerGrid = $<HTMLElement>("theme-picker-grid");
const brandBlockSpans = Array.from(document.querySelectorAll<HTMLSpanElement>(".brand-blocks span"));

const btnMuteSb = $<HTMLButtonElement>("btn-mute-sb");
const sliderSb = $<HTMLInputElement>("slider-sb");
const btnMuteSfx = $<HTMLButtonElement>("btn-mute-sfx");
const sliderSfx = $<HTMLInputElement>("slider-sfx");
const matchVoiceWrap = $<HTMLElement>("match-voice-wrap");
const btnMatchMic = $<HTMLButtonElement>("btn-match-mic");
const btnMatchPtt = $<HTMLButtonElement>("btn-match-ptt");
const btnMatchLeave = $<HTMLButtonElement>("btn-match-leave");
const phaserMount = $<HTMLElement>("phaser-mount");
const keybarItems = $<HTMLElement>("keybar-items");
const keybarHint = $<HTMLElement>("keybar-hint");

// Touch controls
const touchOfferPill = $<HTMLButtonElement>("touch-offer-pill");
const touchQuickTray = $<HTMLElement>("touch-quick-tray");
const tbtnHold = $<HTMLButtonElement>("tbtn-hold");
const tbtnPowerUp = $<HTMLButtonElement>("tbtn-powerup");
const tbtnTarget = $<HTMLButtonElement>("tbtn-target");
const tbtnMic = $<HTMLButtonElement>("tbtn-mic");
const tbtnTray = $<HTMLButtonElement>("tbtn-tray");
const tbtnLeft = $<HTMLButtonElement>("tbtn-left");
const tbtnDown = $<HTMLButtonElement>("tbtn-down");
const tbtnRight = $<HTMLButtonElement>("tbtn-right");
const tbtnCcw = $<HTMLButtonElement>("tbtn-ccw");
const tbtnCw = $<HTMLButtonElement>("tbtn-cw");
const tbtnDrop = $<HTMLButtonElement>("tbtn-drop");

const resultsHero = $<HTMLElement>("results-hero");
const resultsHeroIcon = $<HTMLElement>("results-hero-icon");
const resultsRankBadge = $<HTMLElement>("results-rank-badge");
const resultsTitle = $<HTMLElement>("results-title");
const resultsSubtitle = $<HTMLElement>("results-subtitle");
const resultsBody = $<HTMLElement>("results-body");
const resultsPaTitle = $<HTMLElement>("results-pa-title");
const resultsPaPrefix = $<HTMLElement>("results-pa-prefix");
const resultsVoiceWrap = $<HTMLElement>("results-voice-wrap");
const btnResultsMic = $<HTMLButtonElement>("btn-results-mic");
const btnResultsPtt = $<HTMLButtonElement>("btn-results-ptt");
const resultsTimer = $<HTMLElement>("results-timer");
const resultsPrevSettings = $<HTMLElement>("results-prev-settings");
const btnPaSame = $<HTMLButtonElement>("btn-pa-same");
const btnPaRevote = $<HTMLButtonElement>("btn-pa-revote");
const btnPaNo = $<HTMLButtonElement>("btn-pa-no");
const btnReplayShowcase = $<HTMLButtonElement>("btn-replay-showcase");
const playAgainVotes = $<HTMLElement>("play-again-votes");

const overlayPodiumShowcase = $<HTMLElement>("overlay-podium-showcase");

const overlayFlowPick = $<HTMLElement>("overlay-flow-pick");
const flowPickTriggerDot = $<HTMLElement>("flow-pick-trigger-dot");
const flowPickTriggerText = $<HTMLElement>("flow-pick-trigger-text");
const flowPickTimer = $<HTMLElement>("flow-pick-timer");
const flowPickProgress = $<HTMLElement>("flow-pick-progress");
const flowPickSubtitle = $<HTMLElement>("flow-pick-subtitle");
const flowPickOptions = $<HTMLElement>("flow-pick-options");

const overlaySettings = $<HTMLElement>("overlay-settings");
const overlayLeaderboards = $<HTMLElement>("overlay-leaderboards");
const lbBackendBadge = $<HTMLElement>("lb-backend-badge");
const btnLbSync = $<HTMLButtonElement>("btn-lb-sync");
const btnLbRefresh = $<HTMLButtonElement>("btn-lb-refresh");
const btnLbClose = $<HTMLButtonElement>("btn-lb-close");
const lbTabs = $<HTMLElement>("lb-tabs");
const lbFilterMap = $<HTMLSelectElement>("lb-filter-map");
const lbFilterDiff = $<HTMLSelectElement>("lb-filter-diff");
const lbFilterFlow = $<HTMLSelectElement>("lb-filter-flow");
const lbFilterPowerUpsWrap = $<HTMLElement>("lb-filter-powerups-wrap");
const lbFilterPowerUps = $<HTMLSelectElement>("lb-filter-powerups");
const btnLbReset = $<HTMLButtonElement>("btn-lb-reset");
const lbSummary = $<HTMLElement>("lb-summary");
const lbMyRankBanner = $<HTMLElement>("lb-my-rank-banner");
const lbThead = $<HTMLElement>("lb-thead");
const lbTbody = $<HTMLElement>("lb-tbody");
const lbEmpty = $<HTMLElement>("lb-empty");
const lbStatus = $<HTMLElement>("lb-status");
const btnSettingsDone = $<HTMLButtonElement>("btn-settings-done");
const settingsSliderSb = $<HTMLInputElement>("settings-slider-sb");
const settingsBtnMuteSb = $<HTMLButtonElement>("settings-btn-mute-sb");
const settingsSliderSfx = $<HTMLInputElement>("settings-slider-sfx");
const settingsBtnMuteSfx = $<HTMLButtonElement>("settings-btn-mute-sfx");
const settingsSliderVideo = $<HTMLInputElement>("settings-slider-video");
const settingsBtnMuteVideo = $<HTMLButtonElement>("settings-btn-mute-video");
const settingsSliderVoice = $<HTMLInputElement>("settings-slider-voice");
const settingsBtnMuteVoice = $<HTMLButtonElement>("settings-btn-mute-voice");
const settingsVoiceMode = $<HTMLElement>("settings-voice-mode");
const settingsVoiceHint = $<HTMLElement>("settings-voice-hint");
const settingsVoicePeersSection = $<HTMLElement>("settings-voice-peers-section");
const settingsVoicePeers = $<HTMLElement>("settings-voice-peers");
const settingsTouchMode = $<HTMLElement>("settings-touch-mode");
const settingsTabs = $<HTMLElement>("settings-tabs");
const settingsScroll = overlaySettings.querySelector<HTMLElement>(".settings-scroll");
const syncCodeDisplay = $<HTMLElement>("sync-code-display");
const btnSyncCopy = $<HTMLButtonElement>("btn-sync-copy");
const btnSyncQr = $<HTMLButtonElement>("btn-sync-qr");
const btnSyncCopyLink = $<HTMLButtonElement>("btn-sync-copy-link");
const syncQrWrap = $<HTMLElement>("sync-qr-wrap");
const syncQrImg = $<HTMLImageElement>("sync-qr-img");
const inputSyncCode = $<HTMLInputElement>("input-sync-code");
const btnSyncApply = $<HTMLButtonElement>("btn-sync-apply");
const homeKbdRotCcw = $<HTMLElement>("home-kbd-rot-ccw");
const homeKbdHard = $<HTMLElement>("home-kbd-hard");
const homeKbdHold = $<HTMLElement>("home-kbd-hold");
const homeKbdSb = $<HTMLElement>("home-kbd-sb");
const homeKbdItem = $<HTMLElement>("home-kbd-item");
const puUseKbd = $<HTMLElement>("pu-use-kbd");
const kbActionsGrid = $<HTMLElement>("kb-actions-grid");
const kbSoundboardGrid = $<HTMLElement>("kb-soundboard-grid");
const btnKbReset = $<HTMLButtonElement>("btn-kb-reset");
const kbStatusMsg = $<HTMLElement>("kb-status-msg");
const btnSyncReset = $<HTMLButtonElement>("btn-sync-reset");
const syncStatusMsg = $<HTMLElement>("sync-status-msg");
const sbLoadoutCount = $<HTMLElement>("sb-loadout-count");
const sbPresets = $<HTMLElement>("sb-presets");
const btnSbClear = $<HTMLButtonElement>("btn-sb-clear");
const sbSettingsHint = $<HTMLElement>("sb-settings-hint");
const sbCustomSection = $<HTMLElement>("sb-custom-section");
const sbCustomPickerGrid = $<HTMLElement>("sb-custom-picker-grid");
const sbPickerGrid = $<HTMLElement>("sb-picker-grid");
const videoPickerGrid = $<HTMLElement>("video-picker-grid");
const settingsVideoPreviewWrap = $<HTMLElement>("settings-video-preview-wrap");
const settingsVideoPreviewTitle = $<HTMLElement>("settings-video-preview-title");
const btnSettingsVideoClose = $<HTMLButtonElement>("btn-settings-video-close");
const settingsVideoPreviewEl = $<HTMLVideoElement>("settings-video-preview-el");

const overlayReconnect = $<HTMLElement>("overlay-reconnect");
const roomNoticeToast = $<HTMLElement>("room-notice-toast");
const voiceErrorToast = $<HTMLElement>("voice-error-toast");
const overlayClosed = $<HTMLElement>("overlay-closed");
const overlayClosedIcon = document.getElementById("overlay-closed-icon") as unknown as SVGSVGElement;
const overlayClosedTitle = $<HTMLElement>("overlay-closed-title");
const overlayClosedMsg = $<HTMLElement>("overlay-closed-msg");
const btnClosedRejoin = $<HTMLButtonElement>("btn-closed-rejoin");
const btnClosedHome = $<HTMLButtonElement>("btn-closed-home");

type ScreenName = "home" | "lobby" | "voting" | "match" | "results";
type TouchMode = "auto" | "on" | "off";

const net = new NetworkClient();
const audio = new AudioManager();
const keybindings = new KeybindingsManager();
type RebindTarget = { kind: "action"; id: ActionBindId } | { kind: "soundboard"; slot: number };
let activeRebindTarget: RebindTarget | null = null;
let kbStatusTimer: number | null = null;
let lastSettingsPeersSig = "";
let lastVoiceUiSig = "";
let lastMatchMetaSig = "";
let lastAlivePillSig = "";
let roomNoticeTimer: number | null = null;
let armedKickSessionId = "";
let armedKickTimer: number | null = null;

function showRoomNotice(message: string): void {
  roomNoticeToast.textContent = message;
  roomNoticeToast.classList.remove("hidden");
  if (roomNoticeTimer !== null) window.clearTimeout(roomNoticeTimer);
  roomNoticeTimer = window.setTimeout(() => {
    roomNoticeTimer = null;
    roomNoticeToast.classList.add("hidden");
  }, 3200);
}

function clearKickConfirm(): void {
  armedKickSessionId = "";
  if (armedKickTimer !== null) {
    window.clearTimeout(armedKickTimer);
    armedKickTimer = null;
  }
}

function triggerKickButton(targetSessionId: string, state: RoomStateView): void {
  if (armedKickSessionId === targetSessionId) {
    clearKickConfirm();
    net.sendKickPlayer(targetSessionId);
  } else {
    clearKickConfirm();
    armedKickSessionId = targetSessionId;
    armedKickTimer = window.setTimeout(() => {
      armedKickTimer = null;
      armedKickSessionId = "";
      if (currentState?.phase === "lobby") {
        lastLobbySig = "";
        renderLobby(currentState);
      } else if (currentState?.phase === "results") {
        lastResultsSig = "";
        renderResults(currentState);
      }
    }, 3500);
  }
  if (state.phase === "lobby") {
    lastLobbySig = "";
    renderLobby(state);
  } else if (state.phase === "results") {
    lastResultsSig = "";
    renderResults(state);
  }
}

const voice = new VoiceManager({
  sendVoiceState: (msg) => net.sendVoiceState(msg),
  sendVoiceSignal: (msg) => net.sendVoiceSignal(msg),
  onUiChange: (snap) => renderVoiceUi(snap),
  getAudioContext: () => audio.getAudioContext(),
});

let mediaCatalog: MediaCatalog = { audio: [], videos: [] };
let selectedVideoId: string = readLocal(STORAGE_KEYS.VIDEO_PREF) || VIDEO_PREF_RANDOM;
let activeThemeId: ThemeId = resolveThemeId(readLocal(STORAGE_KEYS.THEME));

let showcaseFinishedForMatch = false;
let pendingShowcaseWaitTimer: number | null = null;
let hasInteractedInVoting = false;

const videoShowcase = new VideoShowcaseController(
  {
    boardVideoCards: $<HTMLElement>("board-video-cards"),
    showcaseBar: $<HTMLElement>("showcase-control-bar"),
    showcaseBarLabel: $<HTMLElement>("showcase-bar-label"),
    showcaseMuteBtn: $<HTMLButtonElement>("btn-showcase-mute"),
    showcaseNextBtn: $<HTMLButtonElement>("btn-showcase-next"),
    overlay: overlayPodiumShowcase,
    phaseLabel: $<HTMLElement>("podium-phase-label"),
    muteBtn: $<HTMLButtonElement>("btn-podium-mute"),
    nextBtn: $<HTMLButtonElement>("btn-podium-next"),
    grid: $<HTMLElement>("podium-stage-grid"),
    winnerStage: $<HTMLElement>("podium-winner-stage"),
    winnerBadge: $<HTMLElement>("podium-winner-badge"),
    winnerName: $<HTMLElement>("podium-winner-name"),
    winnerScore: $<HTMLElement>("podium-winner-score"),
    winnerVideo: $<HTMLVideoElement>("podium-winner-video"),
    winnerSlate: $<HTMLElement>("podium-winner-slate"),
    winnerTapSoundBtn: $<HTMLButtonElement>("btn-podium-winner-sound"),
    runnerStage: $<HTMLElement>("podium-runnerup-stage"),
    runnerBadge: $<HTMLElement>("podium-runnerup-badge"),
    runnerName: $<HTMLElement>("podium-runnerup-name"),
    runnerScore: $<HTMLElement>("podium-runnerup-score"),
    runnerVideo: $<HTMLVideoElement>("podium-runnerup-video"),
    runnerSlate: $<HTMLElement>("podium-runnerup-slate"),
    runnerTapSoundBtn: $<HTMLButtonElement>("btn-podium-runnerup-sound"),
  },
  {
    getVolume: () => audio.videoVolume,
    isMuted: () => audio.videoMuted,
    setMuted: (muted) => audio.setVideoMuted(muted),
    onMuteSync: () => syncAudioControls(),
    getBoardAnchorRect: (sessionId) => matchScene.getBoardAnchorRect(sessionId),
    onPostMatchShowcaseDone: () => {
      showcaseFinishedForMatch = true;
      if (pendingShowcaseWaitTimer !== null) {
        window.clearTimeout(pendingShowcaseWaitTimer);
        pendingShowcaseWaitTimer = null;
      }
      if (currentState?.phase === "results") {
        showScreen("results");
        renderResults(currentState);
      }
    },
    onVideoStopped: () => {
      voice.ensureHealthyPlayback();
    },
  },
);

let currentState: RoomStateView | null = null;
let currentScreen: ScreenName = "home";
let lastPhase = "";
let lanBaseUrl = window.location.origin;
let qrForCode = "";
let localAlive = true;
let attackBannerTimer: number | null = null;
let sbFeedTimer: number | null = null;
let sbHintTimer: number | null = null;
let lastVoiceErrorShown = "";
let voiceErrorToastTimer: number | null = null;
let lastLobbySig = "";
let lastVotingStatusSig = "";
let lastResultsSig = "";
let lastKeybarSig = "";
let lastPowerUpHudSig = "";
let lastTraySig = "";
let trayOpen = false;
let touchMode: TouchMode = "auto";
let game: Phaser.Game | null = null;
let mountObserver: ResizeObserver | null = null;

// Optimistic local vote selections so clicking feels instantaneous
const localVotes: {
  mapId: string;
  difficultyId: string;
  attackMode: string;
  flowMode: string;
  powerUps: string;
  botCount: number | null;
} = {
  mapId: "",
  difficultyId: "",
  attackMode: "",
  flowMode: "",
  powerUps: "",
  botCount: null,
};
let localFlowPick = "";

interface VoteOptionRef {
  btn: HTMLButtonElement;
  countEl: HTMLSpanElement;
  tagsEl: HTMLDivElement;
  lastTagsSig: string;
}

const voteOptionRefs: Record<
  "voteMap" | "voteDifficulty" | "voteAttackMode" | "voteFlowMode",
  Map<string, VoteOptionRef>
> = {
  voteMap: new Map(),
  voteDifficulty: new Map(),
  voteAttackMode: new Map(),
  voteFlowMode: new Map(),
};

interface FlowPickRef {
  btn: HTMLButtonElement;
  badgeEl: HTMLSpanElement;
  tagsEl: HTMLDivElement;
  lastTagsSig: string;
}

const flowPickRefs = new Map<FlowDirection, FlowPickRef>();

function syncProfileToServer(patch: {
  nickname?: string;
  videoId?: string;
  themeId?: string;
}): void {
  fetch("/api/profile", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    keepalive: true,
    body: JSON.stringify({ clientKey: getClientKey(), ...patch }),
  }).catch(() => {});
}

let nickSaveTimer: number | null = null;
let nickSavedHideTimer: number | null = null;
function showNickSavedBadge(): void {
  nickSavedBadge.classList.remove("hidden");
  if (nickSavedHideTimer !== null) window.clearTimeout(nickSavedHideTimer);
  nickSavedHideTimer = window.setTimeout(() => {
    nickSavedHideTimer = null;
    nickSavedBadge.classList.add("hidden");
  }, 1600);
}
function persistNickname(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const clean = sanitizeNickname(trimmed, "");
  if (!clean) return "";
  writeLocal(STORAGE_KEYS.NICKNAME, clean);
  syncProfileToServer({ nickname: clean });
  showNickSavedBadge();
  return clean;
}

inputNickname.addEventListener("input", () => {
  if (nickSaveTimer !== null) window.clearTimeout(nickSaveTimer);
  nickSaveTimer = window.setTimeout(() => {
    nickSaveTimer = null;
    persistNickname(inputNickname.value);
  }, 300);
});
inputNickname.addEventListener("blur", () => {
  if (nickSaveTimer !== null) {
    window.clearTimeout(nickSaveTimer);
    nickSaveTimer = null;
  }
  persistNickname(inputNickname.value);
});

// Prefill saved nickname, touch mode, & ?room= query param
const savedNick = readLocal(STORAGE_KEYS.NICKNAME);
if (savedNick) inputNickname.value = savedNick;
let pendingServerVideoId = "";

// Check ?sync= BEFORE calling /api/profile so a scanned Sync QR hydrates the linked profile immediately
const startupParams = new URLSearchParams(window.location.search);
const rawStartupSync = startupParams.get("sync");
if (rawStartupSync !== null) {
  const normalizedStartupSync = normalizeSyncCode(rawStartupSync);
  startupParams.delete("sync");
  const nextQuery = startupParams.toString();
  const cleanUrl = `${window.location.pathname}${nextQuery ? `?${nextQuery}` : ""}${window.location.hash}`;
  window.history.replaceState({}, "", cleanUrl);
  if (normalizedStartupSync) {
    setClientKey(normalizedStartupSync);
    homeSyncBanner.textContent = `Synced to profile ${normalizedStartupSync}`;
    homeSyncBanner.classList.remove("hidden");
    window.setTimeout(() => {
      homeSyncBanner.classList.add("hidden");
    }, 6000);
  }
}

// Hydrate profile from server (survives hard refreshes & syncs across linked devices)
function hydrateProfileFromServer(overrideLocal = false): Promise<void> {
  return fetch(`/api/profile?clientKey=${encodeURIComponent(getClientKey())}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((profile: { nickname?: string; videoId?: string; themeId?: string } | null) => {
      if (!profile) return;
      if (profile.nickname && (overrideLocal || !inputNickname.value.trim())) {
        inputNickname.value = profile.nickname;
        writeLocal(STORAGE_KEYS.NICKNAME, profile.nickname);
      } else if (inputNickname.value.trim() && !profile.nickname) {
        syncProfileToServer({
          nickname: inputNickname.value.trim(),
          videoId: selectedVideoId,
          themeId: activeThemeId,
        });
      }
      if ((overrideLocal || !readLocal(STORAGE_KEYS.VIDEO_PREF)) && profile.videoId) {
        if (mediaCatalog.videos.length > 0 || profile.videoId === VIDEO_PREF_RANDOM || profile.videoId === VIDEO_PREF_NONE) {
          setSelectedVideo(profile.videoId, false);
        } else {
          pendingServerVideoId = profile.videoId;
        }
      }
      if ((overrideLocal || !readLocal(STORAGE_KEYS.THEME)) && profile.themeId) {
        applyTheme(resolveThemeId(profile.themeId), false, true);
      }
    })
    .catch(() => {});
}
void hydrateProfileFromServer(false);

const savedTouchMode = readLocal(STORAGE_KEYS.TOUCH_MODE);
if (savedTouchMode === "auto" || savedTouchMode === "on" || savedTouchMode === "off") {
  touchMode = savedTouchMode;
}

const urlParams = new URLSearchParams(window.location.search);
const prefillRoom = urlParams.get("room");
if (prefillRoom) {
  inputRoomCode.value = normalizeRoomCode(prefillRoom);
}

// Fetch LAN addresses from server so host sees shareable LAN address + QR
fetch("/api/network-info")
  .then((r) => (r.ok ? r.json() : null))
  .then((info: { port: number; lanAddresses: string[] } | null) => {
    if (info && info.lanAddresses && info.lanAddresses.length > 0) {
      const isLocalhost =
        window.location.hostname === "localhost" || window.location.hostname === "127.0.0.1";
      lanBaseUrl = isLocalhost ? info.lanAddresses[0] : window.location.origin;
    }
    if (currentState?.roomCode && currentScreen === "lobby") {
      void updateQrCode(currentState.roomCode);
    }
  })
  .catch(() => {});

// Phaser 4 game is lazy-booted ONLY when #screen-match is visible so canvas is never 0x0
let matchScene!: MatchScene;
const sceneInstance = new MatchScene({
  getServerNow: () => net.serverNow(),
  getMySessionId: () => net.sessionId,
  getRoomState: () => currentState,
  getKeybindings: () => keybindings,
  isModalOpen: () =>
    !overlaySettings.classList.contains("hidden") ||
    !overlayLeaderboards.classList.contains("hidden") ||
    !overlayClosed.classList.contains("hidden") ||
    !overlayFlowPick.classList.contains("hidden") ||
    !overlayPodiumShowcase.classList.contains("hidden") ||
    videoShowcase.isPostMatchActive(),
  isHoldingMatchScreen: () =>
    currentScreen === "match" &&
    (videoShowcase.isPostMatchActive() || pendingShowcaseWaitTimer !== null),
  onPiecePose: (msg) => net.sendPiecePose(msg),
  onPieceLock: (msg) => net.sendPieceLock(msg),
  onSetTarget: (id) => net.sendSetTarget(id),
  onUsePowerUp: () => {
    const me = currentState?.players?.get(net.sessionId);
    if (me?.heldPowerUp) {
      net.sendUsePowerUp(currentState?.attackMode === "target" ? me.targetId : undefined);
    }
  },
  onReplacePowerUp: (accept) => {
    const me = currentState?.players?.get(net.sessionId);
    if (me?.pendingPowerUp) {
      net.sendReplacePowerUp(accept);
    }
  },
  onSoundboardKey: (slotIndex) => {
    const clipId = audio.soundboardLoadout[slotIndex];
    if (clipId !== undefined) {
      net.sendSoundboard(clipId);
    }
  },
  onEmoteKey: (emoteId) => net.sendEmote(emoteId),
  onPlaySfx: (key) => audio.playSfx(key),
  onLocalStatusChange: (alive) => {
    localAlive = alive;
    syncTouchUtilityLabels();
    renderBottomKeybar(true);
    if (trayOpen) renderTouchTray(true);
  },
});
matchScene = sceneInstance;
matchScene.setTheme(activeThemeId);

const themePillRefs = new Map<ThemeId, HTMLButtonElement>();
const themeCardRefs = new Map<ThemeId, { btn: HTMLButtonElement; check: HTMLSpanElement }>();
const homeBg = new HomeBackground($<HTMLCanvasElement>("home-bg-canvas"));

function applyTheme(themeId: ThemeId, syncServer = true, persistLocal = true): void {
  const resolved = resolveThemeId(themeId);
  activeThemeId = resolved;
  const theme = getTheme(resolved);
  if (persistLocal) {
    writeLocal(STORAGE_KEYS.THEME, resolved);
  }
  if (syncServer) {
    syncProfileToServer({ themeId: resolved });
  }
  document.body.dataset.theme = resolved;

  brandBlockSpans.forEach((span, idx) => {
    span.style.background = theme.swatches[idx % theme.swatches.length];
  });

  for (const [id, btn] of themePillRefs) {
    const selected = id === resolved;
    btn.classList.toggle("selected", selected);
    btn.setAttribute("aria-pressed", String(selected));
  }
  for (const [id, ref] of themeCardRefs) {
    const selected = id === resolved;
    ref.btn.classList.toggle("selected", selected);
    ref.btn.setAttribute("aria-pressed", String(selected));
    ref.check.textContent = selected ? "ACTIVE" : "";
  }

  matchScene.setTheme(resolved);
  homeBg.setTheme(resolved);
  if (game?.canvas) {
    game.canvas.style.backgroundColor = themeBgCss(theme);
  }
}

function initThemePickers(): void {
  homeThemeBar.innerHTML = "";
  themePickerGrid.innerHTML = "";
  themePillRefs.clear();
  themeCardRefs.clear();

  for (const id of THEME_ORDER) {
    const theme = THEMES[id];

    const pill = document.createElement("button");
    pill.type = "button";
    pill.className = "theme-pill";
    pill.dataset.themeId = id;
    const pillSwatches = document.createElement("span");
    pillSwatches.className = "theme-swatches";
    for (const hex of theme.swatches) {
      const i = document.createElement("i");
      i.style.background = hex;
      pillSwatches.appendChild(i);
    }
    const pillLabel = document.createElement("span");
    pillLabel.textContent = theme.shortLabel;
    pill.append(pillSwatches, pillLabel);
    pill.addEventListener("click", () => {
      audio.unlock();
      applyTheme(id);
      pill.blur();
    });
    homeThemeBar.appendChild(pill);
    themePillRefs.set(id, pill);

    const card = document.createElement("button");
    card.type = "button";
    card.className = "theme-card";
    card.dataset.themeId = id;

    const head = document.createElement("div");
    head.className = "theme-card-head";
    const cardName = document.createElement("span");
    cardName.className = "theme-card-name";
    cardName.textContent = theme.label;
    const check = document.createElement("span");
    check.className = "theme-card-check";
    head.append(cardName, check);

    const cardSwatches = document.createElement("span");
    cardSwatches.className = "theme-swatches";
    for (const hex of theme.swatches) {
      const i = document.createElement("i");
      i.style.background = hex;
      cardSwatches.appendChild(i);
    }

    const desc = document.createElement("div");
    desc.className = "theme-card-desc";
    desc.textContent = theme.description;

    card.append(head, cardSwatches, desc);
    card.addEventListener("click", () => {
      audio.unlock();
      applyTheme(id);
      card.blur();
    });
    themePickerGrid.appendChild(card);
    themeCardRefs.set(id, { btn: card, check });
  }

  applyTheme(activeThemeId, false, false);
}
initThemePickers();
const isAnimatedBgScreen = (name: ScreenName): boolean => name === "home" || name === "lobby";
homeBg.setActive(isAnimatedBgScreen(currentScreen));

function syncPhaserSize(): void {
  if (!game) return;
  const rect = phaserMount.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) return;
  const w = Math.floor(rect.width);
  const h = Math.floor(rect.height);
  if (game.scale.width !== w || game.scale.height !== h) {
    game.scale.resize(w, h);
  }
  const canvas = game.canvas;
  if (canvas) {
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
  }
  if (matchScene.cameras?.main) {
    matchScene.cameras.main.setViewport(0, 0, w, h);
  }
  videoShowcase.repositionBoardVideos();
}

function ensurePhaserGame(): void {
  if (game) {
    syncPhaserSize();
    return;
  }
  const rect = phaserMount.getBoundingClientRect();
  const w = rect.width >= 10 ? Math.floor(rect.width) : Math.max(320, window.innerWidth);
  const h = rect.height >= 10 ? Math.floor(rect.height) : Math.max(240, window.innerHeight - 74);

  game = new Phaser.Game({
    type: Phaser.AUTO,
    parent: phaserMount,
    width: w,
    height: h,
    backgroundColor: themeBgCss(getTheme(activeThemeId)),
    scale: {
      mode: Phaser.Scale.NONE,
      autoCenter: Phaser.Scale.NO_CENTER,
      expandParent: false,
    },
    scene: [sceneInstance],
  });

  if (typeof ResizeObserver !== "undefined" && !mountObserver) {
    mountObserver = new ResizeObserver(() => {
      if (currentScreen === "match") {
        syncPhaserSize();
      }
    });
    mountObserver.observe(phaserMount);
  }
  window.addEventListener("resize", () => {
    applyTouchUiClass();
    if (currentScreen === "match") {
      syncPhaserSize();
    }
  });
}

// Touch controls mode (Auto / On / Off)
function shouldShowTouchUi(): boolean {
  if (touchMode === "on") return true;
  if (touchMode === "off") return false;
  const coarse = typeof window.matchMedia === "function" && window.matchMedia("(pointer: coarse)").matches;
  return coarse || window.innerWidth <= 820;
}

function applyTouchUiClass(): void {
  const active = shouldShowTouchUi();
  document.body.classList.toggle("touch-ui", active);
  settingsTouchMode.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.mode === touchMode);
  });
  if (!active && trayOpen) {
    trayOpen = false;
    touchQuickTray.classList.add("hidden");
    tbtnTray.classList.remove("active");
  }
}
applyTouchUiClass();

settingsTouchMode.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    const mode = btn.dataset.mode;
    if (mode === "auto" || mode === "on" || mode === "off") {
      touchMode = mode;
      writeLocal(STORAGE_KEYS.TOUCH_MODE, mode);
      applyTouchUiClass();
      if (currentScreen === "match") {
        requestAnimationFrame(() => syncPhaserSize());
      }
    }
    btn.blur();
  });
});

// Zero-latency hold button binding for touch controls
function bindHoldButton(btn: HTMLButtonElement, onChange: (down: boolean) => void): void {
  let activePointer: number | null = null;
  const press = (e: PointerEvent) => {
    e.preventDefault();
    audio.unlock();
    activePointer = e.pointerId;
    btn.classList.add("pressed");
    onChange(true);
  };
  const release = (e: PointerEvent) => {
    if (activePointer !== null && e.pointerId !== activePointer) return;
    activePointer = null;
    btn.classList.remove("pressed");
    onChange(false);
  };
  btn.addEventListener("pointerdown", press);
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
  btn.addEventListener("pointerleave", release);
}

function bindTapButton(btn: HTMLButtonElement, onTap: () => void): void {
  btn.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    audio.unlock();
    btn.classList.add("pressed");
    onTap();
  });
  const clear = () => btn.classList.remove("pressed");
  btn.addEventListener("pointerup", clear);
  btn.addEventListener("pointercancel", clear);
  btn.addEventListener("pointerleave", clear);
}

const touchButtons = [tbtnHold, tbtnPowerUp, tbtnTarget, tbtnLeft, tbtnDown, tbtnRight, tbtnCcw, tbtnCw, tbtnDrop];
function clearTouchPressedStates(): void {
  for (const btn of touchButtons) {
    btn.classList.remove("pressed");
  }
}

bindHoldButton(tbtnLeft, (d) => matchScene.setVirtualMoveSlot("first", d));
bindHoldButton(tbtnRight, (d) => matchScene.setVirtualMoveSlot("second", d));
bindHoldButton(tbtnDown, (d) => matchScene.setVirtualSoftDrop(d));
bindTapButton(tbtnCcw, () => matchScene.triggerRotate(-1));
bindTapButton(tbtnCw, () => matchScene.triggerRotate(1));
bindTapButton(tbtnDrop, () => matchScene.triggerHardDrop());
bindTapButton(tbtnHold, () => matchScene.triggerHold());
bindTapButton(tbtnPowerUp, () => {
  const me = currentState?.players?.get(net.sessionId);
  if (me?.heldPowerUp) {
    net.sendUsePowerUp(currentState?.attackMode === "target" ? me.targetId : undefined);
  }
});
bindTapButton(tbtnTarget, () => matchScene.triggerCycleTarget());

btnUsePowerUp.addEventListener("click", () => {
  audio.unlock();
  const me = currentState?.players?.get(net.sessionId);
  if (me?.heldPowerUp) {
    net.sendUsePowerUp(currentState?.attackMode === "target" ? me.targetId : undefined);
  }
  btnUsePowerUp.blur();
});
btnOfferSwap.addEventListener("click", () => {
  audio.unlock();
  net.sendReplacePowerUp(true);
  btnOfferSwap.blur();
});
btnOfferKeep.addEventListener("click", () => {
  audio.unlock();
  net.sendReplacePowerUp(false);
  btnOfferKeep.blur();
});
touchOfferPill.addEventListener("click", () => {
  audio.unlock();
  net.sendReplacePowerUp(true);
  touchOfferPill.blur();
});

voteBotsContainer.querySelectorAll<HTMLButtonElement>(".bot-count-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    audio.unlock();
    const count = Number(btn.dataset.bots);
    if (!Number.isInteger(count) || count < 0 || count > 7) return;
    localVotes.botCount = count;
    if (count === 0) {
      localVotes.powerUps = "";
    }
    net.sendVote({ botCount: count });
    if (currentState?.phase === "voting") {
      renderVoting(currentState);
    }
    btn.blur();
  });
});

votePowerUpsContainer.querySelectorAll<HTMLButtonElement>(".powerup-vote-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    audio.unlock();
    const val = btn.dataset.powerups;
    if (val !== "on" && val !== "off") return;
    localVotes.powerUps = val;
    net.sendVote({ powerUps: val });
    if (currentState?.phase === "voting") {
      renderVoting(currentState);
    }
    btn.blur();
  });
});

tbtnTray.addEventListener("click", () => {
  audio.unlock();
  trayOpen = !trayOpen;
  touchQuickTray.classList.toggle("hidden", !trayOpen);
  tbtnTray.classList.toggle("active", trayOpen);
  if (trayOpen) {
    renderTouchTray(true);
  }
  requestAnimationFrame(() => syncPhaserSize());
  tbtnTray.blur();
});

function syncTouchControlsForFlow(flow: FlowDirection): void {
  const labels = getTouchLabelsForFlow(flow);
  tbtnLeft.textContent = labels.first;
  tbtnLeft.setAttribute("aria-label", labels.firstAria);
  tbtnDown.textContent = labels.soft;
  tbtnDown.setAttribute("aria-label", labels.softAria);
  tbtnRight.textContent = labels.second;
  tbtnRight.setAttribute("aria-label", labels.secondAria);
  tbtnDrop.textContent = labels.drop;
  tbtnDrop.setAttribute("aria-label", labels.dropAria);
}

function syncTouchUtilityLabels(): void {
  const isPureSolo = (currentState?.initialPlayerCount ?? 1) <= 1;
  const isTarget =
    currentState?.attackMode === "target" && !isPureSolo && localAlive;
  const showPowerUpBtn = !isPureSolo && Boolean(currentState?.powerUpsEnabled) && localAlive;
  tbtnPowerUp.classList.toggle("hidden", !showPowerUpBtn);
  tbtnTarget.classList.toggle("hidden", !isTarget);
  tbtnMic.classList.toggle("hidden", Boolean(currentState?.isSoloRoom));
  tbtnTray.textContent = localAlive ? "Sounds" : "Emotes";
  renderVoiceUi(voice.getSnapshot());
}

function renderTouchTray(force = false): void {
  if (!trayOpen) return;
  const now = net.serverNow();
  const me = currentState?.players?.get(net.sessionId);

  if (localAlive) {
    const onCooldown = Boolean(me && now < me.soundCooldownUntil);
    const loadout = audio.soundboardLoadout;
    const sig = `sb|${onCooldown}|${loadout.join(",")}`;
    if (!force && sig === lastTraySig) return;
    lastTraySig = sig;
    touchQuickTray.innerHTML = "";
    for (let i = 0; i < loadout.length; i++) {
      const clipId = loadout[i];
      const clipName = audio.getSoundboardDisplayName(clipId);
      if (!clipName) continue;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `touch-tray-btn ${onCooldown ? "cooldown" : ""}`;
      btn.textContent = `${keybindings.getSoundboardLabel(i)} · ${clipName}`;
      btn.addEventListener("click", () => {
        audio.unlock();
        net.sendSoundboard(clipId);
        trayOpen = false;
        touchQuickTray.classList.add("hidden");
        tbtnTray.classList.remove("active");
        requestAnimationFrame(() => syncPhaserSize());
      });
      touchQuickTray.appendChild(btn);
    }
    if (loadout.length === 0) {
      const msg = document.createElement("span");
      msg.className = "keybar-hint";
      msg.textContent = "Pick sounds in Settings";
      touchQuickTray.appendChild(msg);
    }
  } else {
    const emoteLocked = Boolean(me && now < me.emoteExpiresAt);
    const sig = `em|${emoteLocked}`;
    if (!force && sig === lastTraySig) return;
    lastTraySig = sig;
    touchQuickTray.innerHTML = "";
    for (const emote of EMOTES) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `touch-tray-btn emote-mode ${emoteLocked ? "cooldown" : ""}`;
      btn.textContent = emote.label;
      btn.addEventListener("click", () => {
        net.sendEmote(emote.id);
        trayOpen = false;
        touchQuickTray.classList.add("hidden");
        tbtnTray.classList.remove("active");
        requestAnimationFrame(() => syncPhaserSize());
      });
      touchQuickTray.appendChild(btn);
    }
  }
}

// Audio controls initialization (synced between Match topbar and Settings modal)
function syncAudioControls(): void {
  sliderSb.value = String(audio.sbVolume);
  settingsSliderSb.value = String(audio.sbVolume);
  sliderSfx.value = String(audio.sfxVolume);
  settingsSliderSfx.value = String(audio.sfxVolume);
  settingsSliderVideo.value = String(audio.videoVolume);

  btnMuteSb.classList.toggle("muted", audio.sbMuted);
  setBtnLabel(btnMuteSb, audio.sbMuted ? "SB OFF" : "SB");
  settingsBtnMuteSb.classList.toggle("muted", audio.sbMuted);
  setBtnLabel(settingsBtnMuteSb, audio.sbMuted ? "SB OFF" : "SB");

  btnMuteSfx.classList.toggle("muted", audio.sfxMuted);
  setBtnLabel(btnMuteSfx, audio.sfxMuted ? "SFX OFF" : "SFX");
  settingsBtnMuteSfx.classList.toggle("muted", audio.sfxMuted);
  setBtnLabel(settingsBtnMuteSfx, audio.sfxMuted ? "SFX OFF" : "SFX");

  settingsBtnMuteVideo.classList.toggle("muted", audio.videoMuted);
  setBtnLabel(settingsBtnMuteVideo, audio.videoMuted ? "VID OFF" : "VID");
}
syncAudioControls();

settingsSliderVideo.addEventListener("input", () => {
  audio.setVideoVolume(Number(settingsSliderVideo.value));
  settingsVideoPreviewEl.volume = audio.videoVolume;
  videoShowcase.applyAudioPrefs();
  syncAudioControls();
});
settingsSliderVideo.addEventListener("change", () => settingsSliderVideo.blur());
settingsBtnMuteVideo.addEventListener("click", () => {
  audio.setVideoMuted(!audio.videoMuted);
  settingsVideoPreviewEl.muted = audio.videoMuted;
  videoShowcase.applyAudioPrefs();
  syncAudioControls();
  settingsBtnMuteVideo.blur();
});

function renderVoiceUi(snap: VoiceUiSnapshot, force = false): void {
  const isSolo = Boolean(currentState?.isSoloRoom);
  const sig = `${isSolo}|${snap.joined}|${snap.muted}|${snap.speaking}|${snap.mode}|${snap.pttActive}|${snap.volume}|${snap.deafened}|${snap.error}`;
  if (!force && sig === lastVoiceUiSig) return;
  lastVoiceUiSig = sig;
  const showMini = !isSolo;

  votingVoiceWrap.classList.toggle("hidden", !showMini);
  matchVoiceWrap.classList.toggle("hidden", !showMini);
  resultsVoiceWrap.classList.toggle("hidden", !showMini);
  tbtnMic.classList.toggle("hidden", !showMini);

  settingsSliderVoice.value = String(snap.volume);
  settingsBtnMuteVoice.classList.toggle("muted", snap.deafened);
  setBtnLabel(settingsBtnMuteVoice, snap.deafened ? "VC OFF" : "VC");

  const pttLabel = keybindings.getActionLabel("ptt");
  const modeButtons = [
    ...Array.from(lobbyVoiceMode.querySelectorAll<HTMLButtonElement>(".seg-btn")),
    ...Array.from(settingsVoiceMode.querySelectorAll<HTMLButtonElement>(".seg-btn")),
  ];
  for (const btn of modeButtons) {
    const active = btn.dataset.voiceMode === snap.mode;
    btn.classList.toggle("active", active);
    btn.setAttribute("aria-pressed", String(active));
    if (btn.dataset.voiceMode === "ptt") {
      btn.textContent = btn.closest("#lobby-voice-mode")
        ? `PTT (${pttLabel})`
        : `Push-to-Talk (${pttLabel})`;
    }
  }
  settingsVoiceHint.textContent =
    snap.mode === "ptt"
      ? `Push-to-Talk: hold ${pttLabel} key or Talk button to speak.`
      : "Open Mic: click Mic to mute or unmute.";

  const isPtt = snap.mode === "ptt";
  const showOpenMic = !isSolo && !isPtt;
  const showPtt = !isSolo && isPtt;

  const applyMicBtnState = (btn: HTMLButtonElement, kind: "lobby" | "mini") => {
    btn.classList.toggle("hidden", !showOpenMic);
    btn.classList.toggle("is-live", snap.joined && !snap.muted);
    btn.classList.toggle("is-speaking", snap.joined && snap.speaking);
    btn.classList.toggle("is-muted", snap.joined && snap.muted);
    if (kind === "lobby") {
      if (!snap.joined) setBtnLabel(btn, "Join Voice");
      else setBtnLabel(btn, snap.muted ? "Muted" : snap.speaking ? "Speaking" : "Mic On");
    } else {
      if (!snap.joined) setBtnLabel(btn, "MIC");
      else setBtnLabel(btn, snap.muted ? "MUTE" : "ON");
    }
  };

  applyMicBtnState(btnLobbyMic, "lobby");
  applyMicBtnState(btnVotingMic, "mini");
  applyMicBtnState(btnMatchMic, "mini");
  applyMicBtnState(btnResultsMic, "mini");

  btnLobbyMicLeave.classList.toggle("hidden", !snap.joined);

  for (const pttBtn of [btnLobbyPtt, btnVotingPtt, btnMatchPtt, btnResultsPtt]) {
    pttBtn.classList.toggle("hidden", !showPtt);
    pttBtn.classList.toggle("is-armed", snap.joined && !snap.pttActive);
    pttBtn.classList.toggle("is-talking", snap.pttActive);
  }
  setBtnLabel(btnLobbyPtt, snap.pttActive ? "Talking..." : "Hold to Talk");
  setBtnLabel(btnVotingPtt, snap.pttActive ? "LIVE" : "Hold Talk");
  setBtnLabel(btnMatchPtt, snap.pttActive ? "LIVE" : "PTT");
  setBtnLabel(btnResultsPtt, snap.pttActive ? "LIVE" : "Hold Talk");

  tbtnMic.classList.toggle("is-live", snap.joined && !snap.muted);
  tbtnMic.classList.toggle("is-talking", snap.joined && (snap.pttActive || snap.speaking));
  tbtnMic.classList.toggle("is-muted", snap.joined && snap.muted);
  if (snap.mode === "ptt") {
    tbtnMic.textContent = snap.pttActive ? "Talking" : "Hold Talk";
  } else {
    tbtnMic.textContent = !snap.joined ? "Join Mic" : snap.muted ? "Mic Off" : "Mic On";
  }

  lobbyVoiceError.textContent = snap.error;
  lobbyVoiceError.classList.toggle("hidden", !snap.error);

  if (!snap.error) {
    lastVoiceErrorShown = "";
    if (voiceErrorToastTimer !== null) {
      window.clearTimeout(voiceErrorToastTimer);
      voiceErrorToastTimer = null;
    }
    voiceErrorToast.classList.add("hidden");
  } else if (snap.error !== lastVoiceErrorShown && currentScreen !== "lobby") {
    lastVoiceErrorShown = snap.error;
    voiceErrorToast.textContent = snap.error;
    voiceErrorToast.classList.remove("hidden");
    if (voiceErrorToastTimer !== null) window.clearTimeout(voiceErrorToastTimer);
    voiceErrorToastTimer = window.setTimeout(() => {
      voiceErrorToastTimer = null;
      voiceErrorToast.classList.add("hidden");
    }, 5000);
  } else if (currentScreen === "lobby") {
    lastVoiceErrorShown = snap.error;
    voiceErrorToast.classList.add("hidden");
  }

  if (!overlaySettings.classList.contains("hidden") && currentState) {
    renderSettingsVoicePeers(currentState, true);
  }
}

function renderSettingsVoicePeers(state: RoomStateView, force = false): void {
  const show = !state.isSoloRoom;
  settingsVoicePeersSection.classList.toggle("hidden", !show);
  if (!show) return;

  const myId = net.sessionId;
  const peers = getSortedPlayers(state).filter((p) => p.sessionId !== myId && p.connected);
  const sig = peers
    .map(
      (p) =>
        `${p.sessionId}:${p.name}:${p.colorIndex}:${p.voiceJoined}:${p.voiceMuted}:${p.voiceSpeaking}:${voice.isPeerMuted(p.sessionId)}`,
    )
    .join(",");
  if (!force && sig === lastSettingsPeersSig) return;
  lastSettingsPeersSig = sig;

  settingsVoicePeers.innerHTML = "";
  if (peers.length === 0) {
    const empty = document.createElement("div");
    empty.className = "muted small-inline";
    empty.textContent = "Invite friends to hear each other live.";
    settingsVoicePeers.appendChild(empty);
    return;
  }

  for (const p of peers) {
    const row = document.createElement("div");
    row.className = "settings-peer-row";

    const left = document.createElement("div");
    left.className = "settings-peer-left";
    left.appendChild(makePlayerAvatar(p.name, p.colorIndex, true));
    const nameEl = document.createElement("span");
    nameEl.className = "settings-peer-name";
    nameEl.textContent = p.name;
    left.appendChild(nameEl);

    if (p.voiceJoined) {
      const status = document.createElement("span");
      status.className = `player-voice-pill ${
        p.voiceSpeaking ? "is-speaking" : p.voiceMuted ? "is-muted" : "is-live"
      }`;
      const dot = document.createElement("span");
      dot.className = `voice-dot ${p.voiceSpeaking ? "is-speaking" : ""}`;
      status.append(
        dot,
        document.createTextNode(p.voiceSpeaking ? "Speaking" : p.voiceMuted ? "Muted" : "Live"),
      );
      left.appendChild(status);
    }

    const peerMuted = voice.isPeerMuted(p.sessionId);
    const muteBtn = document.createElement("button");
    muteBtn.type = "button";
    muteBtn.className = `icon-btn peer-mute-btn ${peerMuted ? "muted" : ""}`;
    muteBtn.textContent = peerMuted ? "Unmute" : "Mute";
    muteBtn.addEventListener("click", () => {
      voice.togglePeerMute(p.sessionId);
      renderSettingsVoicePeers(state, true);
      if (currentScreen === "lobby") {
        lastLobbySig = "";
        renderLobby(state);
      }
      muteBtn.blur();
    });

    row.append(left, muteBtn);
    settingsVoicePeers.appendChild(row);
  }
}

function bindVoiceModeGroup(container: HTMLElement): void {
  container.querySelectorAll<HTMLButtonElement>(".seg-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.voiceMode;
      if (mode === "open" || mode === "ptt") {
        voice.setMode(mode as VoiceMode);
      }
      btn.blur();
    });
  });
}

function bindPttHoldButton(btn: HTMLButtonElement): void {
  let activePointer: number | null = null;
  const press = (e: PointerEvent) => {
    e.preventDefault();
    audio.unlock();
    activePointer = e.pointerId;
    try {
      btn.setPointerCapture(e.pointerId);
    } catch {
      // ignore if capture is unsupported
    }
    voice.setPttPressed(true);
  };
  const release = (e: PointerEvent) => {
    if (activePointer !== null && e.pointerId !== activePointer) return;
    activePointer = null;
    voice.setPttPressed(false);
  };
  btn.addEventListener("pointerdown", press);
  btn.addEventListener("pointerup", release);
  btn.addEventListener("pointercancel", release);
  btn.addEventListener("lostpointercapture", release);
}

for (const micBtn of [btnLobbyMic, btnVotingMic, btnMatchMic, btnResultsMic]) {
  micBtn.addEventListener("click", () => {
    audio.unlock();
    void voice.toggleMic();
    micBtn.blur();
  });
}
btnLobbyMicLeave.addEventListener("click", () => {
  voice.leaveMic();
  btnLobbyMicLeave.blur();
});
for (const pttBtn of [btnLobbyPtt, btnVotingPtt, btnMatchPtt, btnResultsPtt]) {
  bindPttHoldButton(pttBtn);
}
bindVoiceModeGroup(lobbyVoiceMode);
bindVoiceModeGroup(settingsVoiceMode);

// Mobile touch mic button: tap toggles in Open Mic mode, hold talks in PTT mode
{
  let tbtnMicPointer: number | null = null;
  tbtnMic.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    audio.unlock();
    if (voice.getMode() === "ptt") {
      tbtnMicPointer = e.pointerId;
      try {
        tbtnMic.setPointerCapture(e.pointerId);
      } catch {
        // ignore if capture is unsupported
      }
      voice.setPttPressed(true);
    } else {
      void voice.toggleMic();
    }
  });
  const releaseTouchMic = (e: PointerEvent) => {
    if (voice.getMode() !== "ptt") return;
    if (tbtnMicPointer !== null && e.pointerId !== tbtnMicPointer) return;
    tbtnMicPointer = null;
    voice.setPttPressed(false);
  };
  tbtnMic.addEventListener("pointerup", releaseTouchMic);
  tbtnMic.addEventListener("pointercancel", releaseTouchMic);
  tbtnMic.addEventListener("lostpointercapture", releaseTouchMic);
}

settingsSliderVoice.addEventListener("input", () => {
  voice.setVolume(Number(settingsSliderVoice.value));
});
settingsSliderVoice.addEventListener("change", () => settingsSliderVoice.blur());
settingsBtnMuteVoice.addEventListener("click", () => {
  voice.setDeafened(!voice.isDeafened());
  settingsBtnMuteVoice.blur();
});

// Desktop Push-to-Talk key (customizable in Settings) — never triggers while typing or rebinding
window.addEventListener("keydown", (e) => {
  if (activeRebindTarget !== null) return;
  if (e.code !== keybindings.getActionCode("ptt") || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
  if (!currentState || currentState.isSoloRoom || voice.getMode() !== "ptt") return;
  const target = e.target as HTMLElement | null;
  if (target && (target.tagName === "INPUT" || target.tagName === "TEXTAREA" || target.tagName === "SELECT")) {
    return;
  }
  voice.setPttPressed(true);
});
window.addEventListener("keyup", (e) => {
  if (e.code === keybindings.getActionCode("ptt")) {
    voice.setPttPressed(false);
  }
});
window.addEventListener("blur", () => {
  voice.setPttPressed(false);
});
document.addEventListener("visibilitychange", () => {
  if (document.hidden) voice.setPttPressed(false);
});
window.addEventListener(
  "pointerdown",
  () => {
    voice.unlockPlayback();
  },
  { passive: true },
);
window.addEventListener(
  "keydown",
  () => {
    voice.unlockPlayback();
  },
  { passive: true },
);
renderVoiceUi(voice.getSnapshot());

function bindAudioControl(
  sbRange: HTMLInputElement,
  sbBtn: HTMLButtonElement,
  sfxRange: HTMLInputElement,
  sfxBtn: HTMLButtonElement,
): void {
  sbRange.addEventListener("input", () => {
    audio.unlock();
    audio.setSoundboardVolume(Number(sbRange.value));
    syncAudioControls();
  });
  sbRange.addEventListener("change", () => sbRange.blur());
  sbBtn.addEventListener("click", () => {
    audio.unlock();
    audio.setSoundboardMuted(!audio.sbMuted);
    syncAudioControls();
    sbBtn.blur();
  });

  sfxRange.addEventListener("input", () => {
    audio.unlock();
    audio.setSfxVolume(Number(sfxRange.value));
    syncAudioControls();
  });
  sfxRange.addEventListener("change", () => sfxRange.blur());
  sfxBtn.addEventListener("click", () => {
    audio.unlock();
    audio.setSfxMuted(!audio.sfxMuted);
    syncAudioControls();
    sfxBtn.blur();
  });
}

bindAudioControl(sliderSb, btnMuteSb, sliderSfx, btnMuteSfx);
bindAudioControl(settingsSliderSb, settingsBtnMuteSb, settingsSliderSfx, settingsBtnMuteSfx);

// Soundboard Settings Modal (choose up to 10 clips from custom + built-in)
const sbCardRefs = new Map<SoundboardClipId, { card: HTMLDivElement; badge: HTMLSpanElement }>();
const videoCardRefs = new Map<string, { card: HTMLDivElement; badge: HTMLSpanElement }>();

function getVideoDisplayLabel(videoId: string): string {
  if (!videoId || videoId === VIDEO_PREF_RANDOM) return "Random";
  if (videoId === VIDEO_PREF_NONE) return "None";
  return mediaCatalog.videos.find((v) => v.id === videoId)?.name ?? "Random";
}

function setSelectedVideo(videoId: string, syncServer = true): void {
  const valid =
    videoId === VIDEO_PREF_RANDOM ||
    videoId === VIDEO_PREF_NONE ||
    mediaCatalog.videos.some((v) => v.id === videoId);
  selectedVideoId = valid ? videoId : VIDEO_PREF_RANDOM;
  writeLocal(STORAGE_KEYS.VIDEO_PREF, selectedVideoId);
  if (syncServer) {
    syncProfileToServer({ videoId: selectedVideoId });
  }
  lobbyVideoSelect.value = selectedVideoId;
  renderVideoPickerSelection();
  if (net.currentRoom) {
    net.sendSetVideo(selectedVideoId);
  }
}

function stopSettingsVideoPreview(): void {
  try {
    settingsVideoPreviewEl.pause();
    settingsVideoPreviewEl.removeAttribute("src");
    settingsVideoPreviewEl.load();
  } catch {
    // ignore
  }
  settingsVideoPreviewWrap.classList.add("hidden");
}

function previewSettingsVideo(clip: VideoClip): void {
  settingsVideoPreviewTitle.textContent = clip.name;
  settingsVideoPreviewWrap.classList.remove("hidden");
  settingsVideoPreviewEl.src = clip.url;
  settingsVideoPreviewEl.volume = audio.videoVolume;
  settingsVideoPreviewEl.muted = audio.videoMuted;
  void settingsVideoPreviewEl.play().catch(() => {});
}

btnSettingsVideoClose.addEventListener("click", () => stopSettingsVideoPreview());
lobbyVideoSelect.addEventListener("change", () => {
  setSelectedVideo(lobbyVideoSelect.value);
  lobbyVideoSelect.blur();
});
btnLobbyVideoPreview.addEventListener("click", () => {
  const clip =
    mediaCatalog.videos.find((v) => v.id === selectedVideoId) ??
    (selectedVideoId === VIDEO_PREF_RANDOM ? mediaCatalog.videos[0] : undefined);
  if (!clip) return;
  openSettingsModal("media");
  previewSettingsVideo(clip);
  btnLobbyVideoPreview.blur();
});

function renderVideoPickerSelection(): void {
  for (const [id, ref] of videoCardRefs) {
    const selected = selectedVideoId === id;
    ref.card.classList.toggle("selected", selected);
    ref.badge.textContent = selected ? "✓" : "+";
  }
}

function buildVideoPickerDom(): void {
  lobbyVideoSelect.innerHTML = "";
  const addOpt = (value: string, label: string) => {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    lobbyVideoSelect.appendChild(opt);
  };
  addOpt(VIDEO_PREF_RANDOM, "Random video");
  addOpt(VIDEO_PREF_NONE, "No video");
  for (const clip of mediaCatalog.videos) {
    addOpt(clip.id, clip.name);
  }
  const valid =
    selectedVideoId === VIDEO_PREF_RANDOM ||
    selectedVideoId === VIDEO_PREF_NONE ||
    mediaCatalog.videos.some((v) => v.id === selectedVideoId);
  if (!valid) {
    selectedVideoId = VIDEO_PREF_RANDOM;
    writeLocal(STORAGE_KEYS.VIDEO_PREF, selectedVideoId);
  }
  lobbyVideoSelect.value = selectedVideoId;

  videoPickerGrid.innerHTML = "";
  videoCardRefs.clear();

  const addVideoCard = (id: string, name: string, clip?: VideoClip) => {
    const card = document.createElement("div");
    card.className = "sb-pick-card";
    if (clip) card.classList.add("is-custom");
    card.setAttribute("role", "button");
    card.tabIndex = 0;

    const left = document.createElement("div");
    left.className = "sb-pick-left";
    const badge = document.createElement("span");
    badge.className = "sb-key-badge";
    badge.textContent = "+";
    const label = document.createElement("span");
    label.className = "sb-pick-name";
    label.textContent = name;
    left.append(badge, label);

    const choose = () => setSelectedVideo(id);
    card.addEventListener("click", choose);
    card.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " ") {
        e.preventDefault();
        choose();
      }
    });

    card.appendChild(left);
    if (clip) {
      const previewBtn = document.createElement("button");
      previewBtn.type = "button";
      previewBtn.className = "sb-preview-btn";
      previewBtn.title = `Preview ${clip.name}`;
      previewBtn.textContent = "▶";
      previewBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        previewSettingsVideo(clip);
        previewBtn.blur();
      });
      card.appendChild(previewBtn);
    }

    videoPickerGrid.appendChild(card);
    videoCardRefs.set(id, { card, badge });
  };

  addVideoCard(VIDEO_PREF_RANDOM, "Random");
  addVideoCard(VIDEO_PREF_NONE, "None");
  for (const clip of mediaCatalog.videos) {
    addVideoCard(clip.id, clip.name, clip);
  }
  renderVideoPickerSelection();
}

function showSbSettingsHint(msg: string): void {
  sbSettingsHint.textContent = msg;
  sbSettingsHint.classList.remove("hidden");
  if (sbHintTimer) window.clearTimeout(sbHintTimer);
  sbHintTimer = window.setTimeout(() => {
    sbSettingsHint.classList.add("hidden");
  }, 2400);
}

function renderSoundboardPicker(): void {
  const loadout = audio.soundboardLoadout;
  sbLoadoutCount.textContent = `Selected: ${loadout.length} / ${MAX_SOUNDBOARD_SLOTS}`;

  for (const [clipId, ref] of sbCardRefs) {
    const slotIdx = loadout.indexOf(clipId);
    const selected = slotIdx !== -1;
    ref.card.classList.toggle("selected", selected);
    ref.badge.textContent = selected ? keybindings.getSoundboardLabel(slotIdx) : "+";
  }
  renderKeybindingsDom();
}

function showKbStatus(msg: string, tone: "ok" | "info" | "error"): void {
  kbStatusMsg.textContent = msg;
  kbStatusMsg.classList.remove("hidden", "is-ok", "is-info", "is-error");
  kbStatusMsg.classList.add(`is-${tone}`);
  if (kbStatusTimer !== null) window.clearTimeout(kbStatusTimer);
  kbStatusTimer = window.setTimeout(() => {
    kbStatusTimer = null;
    kbStatusMsg.classList.add("hidden");
  }, 4200);
}

function renderKeybindingsDom(): void {
  kbActionsGrid.innerHTML = "";
  for (const id of ACTION_BIND_ORDER) {
    const row = document.createElement("div");
    row.className = "kb-row";
    const meta = document.createElement("div");
    meta.className = "kb-row-meta";
    const lbl = document.createElement("span");
    lbl.className = "kb-row-label";
    lbl.textContent = ACTION_BIND_LABELS[id];
    meta.appendChild(lbl);

    const isListening =
      activeRebindTarget?.kind === "action" && activeRebindTarget.id === id;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `kb-key-btn${isListening ? " is-listening" : ""}`;
    btn.dataset.kbAction = id;
    btn.textContent = isListening ? "Press key..." : keybindings.getActionLabel(id);
    btn.addEventListener("click", () => {
      activeRebindTarget = isListening ? null : { kind: "action", id };
      renderKeybindingsDom();
      if (!isListening) {
        showKbStatus(`Press a new key for ${ACTION_BIND_LABELS[id]} (Esc cancels).`, "info");
      }
      btn.blur();
    });

    row.append(meta, btn);
    kbActionsGrid.appendChild(row);
  }

  kbSoundboardGrid.innerHTML = "";
  const loadout = audio.soundboardLoadout;
  for (let slot = 0; slot < MAX_SOUNDBOARD_SLOTS; slot++) {
    const row = document.createElement("div");
    row.className = "kb-row";
    const meta = document.createElement("div");
    meta.className = "kb-row-meta";
    const lbl = document.createElement("span");
    lbl.className = "kb-row-label";
    lbl.textContent = `Sound ${slot + 1}`;
    const sub = document.createElement("span");
    sub.className = "kb-row-sub";
    const clipId = loadout[slot];
    sub.textContent = clipId !== undefined
      ? (audio.getSoundboardDisplayName(clipId) || "Assigned")
      : "Empty slot";
    meta.append(lbl, sub);

    const isListening =
      activeRebindTarget?.kind === "soundboard" && activeRebindTarget.slot === slot;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `kb-key-btn${isListening ? " is-listening" : ""}`;
    btn.dataset.kbSlot = String(slot);
    btn.textContent = isListening ? "Press key..." : keybindings.getSoundboardLabel(slot);
    btn.addEventListener("click", () => {
      activeRebindTarget = isListening ? null : { kind: "soundboard", slot };
      renderKeybindingsDom();
      if (!isListening) {
        showKbStatus(`Press a new key for Sound ${slot + 1} (Esc cancels).`, "info");
      }
      btn.blur();
    });

    row.append(meta, btn);
    kbSoundboardGrid.appendChild(row);
  }
}

function syncKeybindingDisplays(): void {
  homeKbdRotCcw.textContent = keybindings.getActionLabel("rotateCcw");
  homeKbdHard.textContent = keybindings.getActionLabel("hardDrop");
  homeKbdHold.textContent = keybindings.getActionLabel("hold");
  homeKbdItem.textContent = keybindings.getActionLabel("usePowerUp");
  const sbFirst = keybindings.getSoundboardLabel(0);
  const sbLast = keybindings.getSoundboardLabel(9);
  const isDefaultSb =
    keybindings.getSoundboardCode(0) === "Digit1" &&
    keybindings.getSoundboardCode(9) === "Digit0";
  homeKbdSb.textContent = isDefaultSb ? "1–0" : `${sbFirst}…${sbLast}`;

  puUseKbd.textContent = keybindings.getActionLabel("usePowerUp");
  btnOfferSwap.textContent = `Swap (${keybindings.getActionLabel("swapOffer")})`;
  btnUsePowerUp.title = `Use held power-up (${keybindings.getActionLabel("usePowerUp")})`;

  renderVoiceUi(voice.getSnapshot());
  renderSoundboardPicker();
  renderBottomKeybar(true);
  if (trayOpen) renderTouchTray(true);
}

btnKbReset.addEventListener("click", () => {
  activeRebindTarget = null;
  keybindings.resetDefaults();
  syncKeybindingDisplays();
  showKbStatus("Reset all keys to defaults.", "ok");
  btnKbReset.blur();
});

// Capture-phase listener so rebinding grabs any key cleanly without firing shortcuts or closing Settings
window.addEventListener(
  "keydown",
  (e) => {
    if (!activeRebindTarget) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.repeat) return;

    if (e.code === "Escape") {
      activeRebindTarget = null;
      renderKeybindingsDom();
      showKbStatus("Key change cancelled.", "info");
      return;
    }

    const target = activeRebindTarget;
    const res =
      target.kind === "action"
        ? keybindings.rebindAction(target.id, e.code)
        : keybindings.rebindSoundboardSlot(target.slot, e.code);

    if (!res.ok) {
      showKbStatus(res.error || "That key cannot be bound.", "error");
      return;
    }

    const targetLabel =
      target.kind === "action"
        ? ACTION_BIND_LABELS[target.id]
        : `Sound ${target.slot + 1}`;
    const boundLabel =
      target.kind === "action"
        ? keybindings.getActionLabel(target.id)
        : keybindings.getSoundboardLabel(target.slot);

    activeRebindTarget = null;
    syncKeybindingDisplays();
    if (res.swappedWith) {
      showKbStatus(`Swapped ${targetLabel} (${boundLabel}) ↔ ${res.swappedWith}.`, "ok");
    } else {
      showKbStatus(`Bound ${targetLabel} to ${boundLabel}.`, "ok");
    }
  },
  true,
);

syncKeybindingDisplays();

function createSoundCard(
  clipId: SoundboardClipId,
  clipName: string,
  isCustom: boolean,
  clipUrl?: string,
): void {
  const card = document.createElement("div");
  card.className = `sb-pick-card${isCustom ? " is-custom" : ""}`;
  card.setAttribute("role", "button");
  card.tabIndex = 0;

  const left = document.createElement("div");
  left.className = "sb-pick-left";
  const badge = document.createElement("span");
  badge.className = "sb-key-badge";
  badge.textContent = "+";
  const name = document.createElement("span");
  name.className = "sb-pick-name";
  name.textContent = clipName;
  left.appendChild(badge);
  left.appendChild(name);

  const previewBtn = document.createElement("button");
  previewBtn.type = "button";
  previewBtn.className = "sb-preview-btn";
  previewBtn.title = `Preview ${clipName}`;
  previewBtn.textContent = "▶";
  previewBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    audio.unlock();
    void audio.previewSoundboard(clipId, clipUrl);
    previewBtn.blur();
  });

  const toggleClip = () => {
    audio.unlock();
    const next = [...audio.soundboardLoadout];
    const idx = next.indexOf(clipId);
    if (idx !== -1) {
      next.splice(idx, 1);
    } else {
      if (next.length >= MAX_SOUNDBOARD_SLOTS) {
        showSbSettingsHint(`Maximum ${MAX_SOUNDBOARD_SLOTS} sounds selected. Unselect one to add another.`);
        return;
      }
      next.push(clipId);
    }
    audio.setSoundboardLoadout(next);
    renderSoundboardPicker();
    if (currentScreen === "match") {
      renderBottomKeybar(true);
      if (trayOpen) renderTouchTray(true);
    }
  };

  card.addEventListener("click", toggleClip);
  card.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      toggleClip();
    }
  });

  card.appendChild(left);
  card.appendChild(previewBtn);
  if (isCustom) {
    sbCustomPickerGrid.appendChild(card);
  } else {
    sbPickerGrid.appendChild(card);
  }
  sbCardRefs.set(clipId, { card, badge });
}

function initSoundboardSettingsDom(): void {
  sbPresets.innerHTML = "";
  const presets: Array<{ label: string; ids: SoundboardClipId[] }> = [
    ...SOUNDBOARD_PRESETS.map((p) => ({ label: p.label, ids: p.ids })),
  ];
  if (mediaCatalog.audio.length > 0) {
    presets.unshift({
      label: "Custom",
      ids: mediaCatalog.audio.slice(0, MAX_SOUNDBOARD_SLOTS).map((c) => c.id),
    });
  }
  for (const preset of presets) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost btn-sm";
    btn.textContent = preset.label;
    btn.addEventListener("click", () => {
      audio.unlock();
      audio.setSoundboardLoadout(preset.ids);
      renderSoundboardPicker();
      if (currentScreen === "match") {
        renderBottomKeybar(true);
        if (trayOpen) renderTouchTray(true);
      }
      btn.blur();
    });
    sbPresets.appendChild(btn);
  }

  sbCardRefs.clear();
  sbCustomPickerGrid.innerHTML = "";
  sbPickerGrid.innerHTML = "";

  const customClips: CustomAudioClip[] = mediaCatalog.audio;
  sbCustomSection.classList.toggle("hidden", customClips.length === 0);
  for (const clip of customClips) {
    createSoundCard(clip.id, clip.name, true, clip.url);
  }
  for (const clip of SOUNDBOARD_CLIPS) {
    createSoundCard(clip.id, clip.name, false);
  }

  renderSoundboardPicker();
}
initSoundboardSettingsDom();
buildVideoPickerDom();

// Load custom MEDIA/AUDIO & MEDIA/VIDEO catalog live from server
fetch("/api/media")
  .then((r) => (r.ok ? r.json() : null))
  .then((catalog: MediaCatalog | null) => {
    if (!catalog) return;
    mediaCatalog = {
      audio: Array.isArray(catalog.audio) ? catalog.audio : [],
      videos: Array.isArray(catalog.videos) ? catalog.videos : [],
    };
    audio.setCustomAudioClips(mediaCatalog.audio);
    initSoundboardSettingsDom();
    if (pendingServerVideoId) {
      const vid = pendingServerVideoId;
      pendingServerVideoId = "";
      if (!readLocal(STORAGE_KEYS.VIDEO_PREF)) {
        selectedVideoId = vid;
      }
    }
    buildVideoPickerDom();
    if (currentScreen === "lobby" && currentState) {
      lastLobbySig = "";
      renderLobby(currentState);
    } else if (currentScreen === "match") {
      renderBottomKeybar(true);
      if (trayOpen) renderTouchTray(true);
    }
  })
  .catch(() => {});

type SettingsTab = "audio" | "controls" | "soundboard" | "media" | "sync";

function setSettingsTab(tab: SettingsTab): void {
  if (tab !== "controls") {
    activeRebindTarget = null;
    renderKeybindingsDom();
  }
  if (tab !== "media") {
    stopSettingsVideoPreview();
  }
  settingsTabs.querySelectorAll<HTMLButtonElement>(".settings-tab").forEach((btn) => {
    const active = btn.dataset.settingsTab === tab;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-selected", String(active));
  });
  overlaySettings.querySelectorAll<HTMLElement>(".settings-panel").forEach((panel) => {
    panel.classList.toggle("hidden", panel.dataset.settingsPanel !== tab);
  });
  if (settingsScroll) settingsScroll.scrollTop = 0;
}

settingsTabs.querySelectorAll<HTMLButtonElement>(".settings-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.settingsTab as SettingsTab | undefined;
    if (!tab) return;
    setSettingsTab(tab);
    btn.blur();
  });
});

function openSettingsModal(initialTab: SettingsTab = "audio"): void {
  audio.unlock();
  syncAudioControls();
  renderVoiceUi(voice.getSnapshot());
  if (currentState) {
    renderSettingsVoicePeers(currentState, true);
  } else {
    settingsVoicePeersSection.classList.add("hidden");
  }
  applyTouchUiClass();
  renderSyncCodeUi();
  renderSoundboardPicker();
  sbSettingsHint.classList.add("hidden");
  setSettingsTab(initialTab);
  overlaySettings.classList.remove("hidden");
}

let syncResetArmed = false;
let syncResetTimer: number | null = null;
let syncStatusTimer: number | null = null;

function showSyncStatus(msg: string, isError = false): void {
  syncStatusMsg.textContent = msg;
  syncStatusMsg.classList.remove("hidden", "is-ok", "is-error");
  syncStatusMsg.classList.add(isError ? "is-error" : "is-ok");
  if (syncStatusTimer !== null) window.clearTimeout(syncStatusTimer);
  syncStatusTimer = window.setTimeout(() => {
    syncStatusTimer = null;
    syncStatusMsg.classList.add("hidden");
  }, 5000);
}

function getSyncUrl(code: string): string {
  return `${lanBaseUrl}/?sync=${encodeURIComponent(code)}`;
}

async function updateSyncQr(): Promise<void> {
  if (syncQrWrap.classList.contains("hidden")) return;
  try {
    syncQrImg.src = await QRCode.toDataURL(getSyncUrl(getClientKey()), {
      width: 220,
      margin: 1,
      color: { dark: "#111317", light: "#ffffff" },
    });
  } catch {
    // ignore QR errors
  }
}

function resetSyncResetButton(): void {
  syncResetArmed = false;
  if (syncResetTimer !== null) {
    window.clearTimeout(syncResetTimer);
    syncResetTimer = null;
  }
  btnSyncReset.textContent = "New Code";
}

function renderSyncCodeUi(): void {
  syncCodeDisplay.textContent = getClientKey();
  resetSyncResetButton();
  void updateSyncQr();
}

btnSyncCopy.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(getClientKey());
    btnSyncCopy.textContent = "Copied!";
    window.setTimeout(() => {
      btnSyncCopy.textContent = "Copy";
    }, 1200);
  } catch {
    showSyncStatus("Could not copy automatically — select the code above.", true);
  }
  btnSyncCopy.blur();
});

btnSyncCopyLink.addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(getSyncUrl(getClientKey()));
    btnSyncCopyLink.textContent = "Link Copied!";
    window.setTimeout(() => {
      btnSyncCopyLink.textContent = "Copy Link";
    }, 1400);
  } catch {
    showSyncStatus("Could not copy link automatically.", true);
  }
  btnSyncCopyLink.blur();
});

btnSyncQr.addEventListener("click", () => {
  const willShow = syncQrWrap.classList.contains("hidden");
  syncQrWrap.classList.toggle("hidden", !willShow);
  btnSyncQr.textContent = willShow ? "Hide QR" : "QR";
  if (willShow) {
    void updateSyncQr();
  }
  btnSyncQr.blur();
});

btnSyncApply.addEventListener("click", () => {
  const code = normalizeSyncCode(inputSyncCode.value);
  if (!code) {
    showSyncStatus("Enter a valid Sync Code like BB-7K4M-9P2X.", true);
    return;
  }
  setClientKey(code);
  inputSyncCode.value = "";
  renderSyncCodeUi();
  net.sendProfileKey(code);
  void hydrateProfileFromServer(true);
  showSyncStatus(`Linked! Leaderboards now use ${code}.`);
  btnSyncApply.blur();
});

inputSyncCode.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    btnSyncApply.click();
  }
});

btnSyncReset.addEventListener("click", () => {
  if (!syncResetArmed) {
    syncResetArmed = true;
    btnSyncReset.textContent = "Confirm New?";
    if (syncResetTimer !== null) window.clearTimeout(syncResetTimer);
    syncResetTimer = window.setTimeout(() => {
      resetSyncResetButton();
    }, 4000);
    return;
  }
  resetSyncResetButton();
  const next = regenerateClientKey();
  net.sendProfileKey(next);
  renderSyncCodeUi();
  showSyncStatus(`Generated new profile code ${next}.`);
  btnSyncReset.blur();
});

btnLbSync.addEventListener("click", () => {
  closeLeaderboardsModal();
  openSettingsModal("sync");
  btnLbSync.blur();
});

function closeSettingsModal(): void {
  activeRebindTarget = null;
  stopSettingsVideoPreview();
  overlaySettings.classList.add("hidden");
  if (currentScreen === "match") {
    renderBottomKeybar(true);
    if (trayOpen) renderTouchTray(true);
    requestAnimationFrame(() => syncPhaserSize());
  }
}

btnHomeSettings.addEventListener("click", () => { openSettingsModal(); btnHomeSettings.blur(); });
btnLobbySettings.addEventListener("click", () => { openSettingsModal(); btnLobbySettings.blur(); });
btnMatchSettings.addEventListener("click", () => { openSettingsModal(); btnMatchSettings.blur(); });
btnSettingsDone.addEventListener("click", () => { closeSettingsModal(); btnSettingsDone.blur(); });
btnSbClear.addEventListener("click", () => {
  audio.setSoundboardLoadout([]);
  renderSoundboardPicker();
  if (currentScreen === "match") {
    renderBottomKeybar(true);
    if (trayOpen) renderTouchTray(true);
  }
  btnSbClear.blur();
});
overlaySettings.addEventListener("click", (e) => {
  if (e.target === overlaySettings) closeSettingsModal();
});
window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !overlayLeaderboards.classList.contains("hidden")) {
    closeLeaderboardsModal();
    return;
  }
  if (e.key === "Escape" && !overlaySettings.classList.contains("hidden")) {
    closeSettingsModal();
  }
});

// ==================== Leaderboards Modal ====================

let activeLbTab: LeaderboardTab = "multiplayer_wins";
let lbRequestSeq = 0;

function syncLbFilterVisibility(): void {
  lbTabs.querySelectorAll<HTMLButtonElement>(".lb-tab").forEach((btn) => {
    const isActive = btn.dataset.lbTab === activeLbTab;
    btn.classList.toggle("is-active", isActive);
    btn.setAttribute("aria-selected", String(isActive));
  });
  lbFilterPowerUpsWrap.classList.toggle("hidden", activeLbTab === "solo");
}

function resetLbFilters(): void {
  lbFilterMap.value = "all";
  lbFilterDiff.value = "all";
  lbFilterFlow.value = "all";
  lbFilterPowerUps.value = "all";
}

function openLeaderboardsModal(fromResults = false): void {
  if (fromResults && currentState) {
    const botCount = currentState.isSoloRoom ? (currentState.botCount ?? 0) : 0;
    const isPureSolo = (currentState.initialPlayerCount ?? 1) <= 1;
    if (currentState.isSoloRoom && botCount > 0) {
      activeLbTab = "bots";
    } else if (isPureSolo) {
      activeLbTab = "solo";
    } else {
      activeLbTab = "multiplayer_score";
    }
    lbFilterMap.value = MAP_ORDER.includes(currentState.mapId as MapId)
      ? currentState.mapId
      : "all";
    lbFilterDiff.value = DIFFICULTY_ORDER.includes(currentState.difficultyId as DifficultyId)
      ? currentState.difficultyId
      : "all";
    lbFilterFlow.value = FLOW_MODES.includes(currentState.flowMode as FlowMode)
      ? currentState.flowMode
      : "all";
    lbFilterPowerUps.value =
      activeLbTab === "solo" ? "all" : currentState.powerUpsEnabled ? "on" : "off";
  } else {
    activeLbTab = "multiplayer_wins";
    resetLbFilters();
  }
  syncLbFilterVisibility();
  overlayLeaderboards.classList.remove("hidden");
  void fetchAndRenderLeaderboards();
}

function closeLeaderboardsModal(): void {
  overlayLeaderboards.classList.add("hidden");
}

function renderLbCategoryTags(
  mapId: MapId,
  diffId: DifficultyId,
  flowMode: FlowMode,
  powerUpsEnabled: boolean,
  includePowerUps: boolean,
): HTMLElement {
  const wrap = document.createElement("span");
  wrap.className = "lb-cat-tags";
  const tags = [
    MAPS[mapId]?.label ?? mapId,
    DIFFICULTIES[diffId]?.label ?? diffId,
    FLOW_MODE_LABELS[flowMode]?.label ?? flowMode,
  ];
  if (includePowerUps) {
    tags.push(powerUpsEnabled ? "PU On" : "PU Off");
  }
  for (const label of tags) {
    const tag = document.createElement("span");
    tag.className = "lb-tag";
    tag.textContent = label;
    wrap.appendChild(tag);
  }
  return wrap;
}

async function fetchAndRenderLeaderboards(): Promise<void> {
  const seq = ++lbRequestSeq;
  lbSummary.textContent = "Loading rankings...";
  lbMyRankBanner.classList.add("hidden");
  lbEmpty.classList.add("hidden");
  lbStatus.classList.remove("is-error");
  lbStatus.textContent = "Loading...";
  lbStatus.classList.remove("hidden");
  lbTbody.innerHTML = "";

  const params = new URLSearchParams({
    tab: activeLbTab,
    mapId: lbFilterMap.value || "all",
    difficultyId: lbFilterDiff.value || "all",
    flowMode: lbFilterFlow.value || "all",
    powerUps: activeLbTab === "solo" ? "all" : lbFilterPowerUps.value || "all",
    limit: "50",
    playerKey: getClientKey(),
  });

  try {
    const res = await fetch(`/api/leaderboards?${params.toString()}`);
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const data = (await res.json()) as LeaderboardResponse;
    if (seq !== lbRequestSeq) return;

    lbStatus.classList.add("hidden");
    lbBackendBadge.classList.remove("hidden");
    lbBackendBadge.textContent = data.backend === "supabase" ? "Cloud" : "LAN Local";
    lbBackendBadge.classList.toggle("is-cloud", data.backend === "supabase");

    const showCategoryCol =
      activeLbTab !== "multiplayer_wins" &&
      (lbFilterMap.value === "all" ||
        lbFilterDiff.value === "all" ||
        lbFilterFlow.value === "all" ||
        (activeLbTab !== "solo" && lbFilterPowerUps.value === "all"));

    lbThead.innerHTML = "";
    const headRow = document.createElement("tr");
    const addTh = (label: string, cls = "") => {
      const th = document.createElement("th");
      th.textContent = label;
      if (cls) th.className = cls;
      headRow.appendChild(th);
    };

    if (activeLbTab === "multiplayer_wins") {
      addTh("Rank");
      addTh("Player");
      addTh("Wins", "num");
      addTh("Win %", "num lb-col-opt");
      addTh("Matches", "num lb-col-opt");
      addTh("Best Score", "num");
      addTh("Rows Sent", "num lb-col-opt");
    } else {
      addTh("Rank");
      addTh("Player");
      if (showCategoryCol) addTh("Category", "lb-col-opt");
      addTh("Score", "num");
      addTh("Lines", "num");
      if (activeLbTab !== "solo") addTh("Sent", "num lb-col-opt");
      addTh("Time", "num lb-col-opt");
    }
    lbThead.appendChild(headRow);

    lbSummary.textContent =
      data.totalPlayers === 0
        ? "No ranked players yet"
        : `${data.totalPlayers} ${data.totalPlayers === 1 ? "player" : "players"} ranked`;

    if (data.myEntry) {
      lbMyRankBanner.classList.remove("hidden");
      if (activeLbTab === "multiplayer_wins") {
        const me = data.myEntry as LeaderboardWinsEntry;
        lbMyRankBanner.textContent = `Your Rank: #${me.rank} · ${me.wins} ${me.wins === 1 ? "win" : "wins"}`;
      } else {
        const me = data.myEntry as LeaderboardScoreEntry;
        lbMyRankBanner.textContent = `Your Best: #${me.rank} · ${me.score.toLocaleString()} pts`;
      }
    }

    if (data.entries.length === 0) {
      lbEmpty.classList.remove("hidden");
      return;
    }

    lbTbody.innerHTML = "";
    if (activeLbTab === "multiplayer_wins") {
      for (const entry of data.entries as LeaderboardWinsEntry[]) {
        const tr = document.createElement("tr");
        if (entry.isMe) tr.classList.add("lb-row-me");

        const tdRank = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = `rank-pill rank-${Math.min(entry.rank, 4)}`;
        pill.textContent = formatOrdinal(entry.rank);
        tdRank.appendChild(pill);

        const tdName = document.createElement("td");
        const nameWrap = document.createElement("span");
        nameWrap.className = "lb-player-cell";
        nameWrap.textContent = entry.nickname;
        if (entry.isMe) {
          const you = document.createElement("span");
          you.className = "badge-you";
          you.textContent = "(you)";
          nameWrap.appendChild(you);
        }
        tdName.appendChild(nameWrap);

        const tdWins = document.createElement("td");
        tdWins.className = "num results-score";
        tdWins.textContent = String(entry.wins);

        const tdWinRate = document.createElement("td");
        tdWinRate.className = "num lb-col-opt";
        tdWinRate.textContent = `${entry.winRate}%`;

        const tdMatches = document.createElement("td");
        tdMatches.className = "num lb-col-opt";
        tdMatches.textContent = String(entry.matchesPlayed);

        const tdBest = document.createElement("td");
        tdBest.className = "num";
        tdBest.textContent = entry.bestScore.toLocaleString();

        const tdSent = document.createElement("td");
        tdSent.className = "num lb-col-opt";
        tdSent.textContent = String(entry.totalRowsSent);

        tr.append(tdRank, tdName, tdWins, tdWinRate, tdMatches, tdBest, tdSent);
        lbTbody.appendChild(tr);
      }
    } else {
      for (const entry of data.entries as LeaderboardScoreEntry[]) {
        const tr = document.createElement("tr");
        if (entry.isMe) tr.classList.add("lb-row-me");

        const tdRank = document.createElement("td");
        const pill = document.createElement("span");
        pill.className = `rank-pill rank-${Math.min(entry.rank, 4)}`;
        pill.textContent = formatOrdinal(entry.rank);
        tdRank.appendChild(pill);

        const tdName = document.createElement("td");
        const nameWrap = document.createElement("span");
        nameWrap.className = "lb-player-cell";
        nameWrap.textContent = entry.nickname;
        if (entry.isMe) {
          const you = document.createElement("span");
          you.className = "badge-you";
          you.textContent = "(you)";
          nameWrap.appendChild(you);
        }
        tdName.appendChild(nameWrap);

        tr.append(tdRank, tdName);

        if (showCategoryCol) {
          const tdCat = document.createElement("td");
          tdCat.className = "lb-col-opt";
          tdCat.appendChild(
            renderLbCategoryTags(
              entry.mapId,
              entry.difficultyId,
              entry.flowMode,
              entry.powerUpsEnabled,
              activeLbTab !== "solo",
            ),
          );
          tr.appendChild(tdCat);
        }

        const tdScore = document.createElement("td");
        tdScore.className = "num results-score";
        tdScore.textContent = entry.score.toLocaleString();

        const tdLines = document.createElement("td");
        tdLines.className = "num";
        tdLines.textContent = String(entry.linesCleared);

        tr.append(tdScore, tdLines);

        if (activeLbTab !== "solo") {
          const tdSent = document.createElement("td");
          tdSent.className = "num lb-col-opt";
          tdSent.textContent = String(entry.rowsSent);
          tr.appendChild(tdSent);
        }

        const tdTime = document.createElement("td");
        tdTime.className = "num lb-col-opt";
        tdTime.textContent = formatDuration(entry.survivalMs);
        tr.appendChild(tdTime);

        lbTbody.appendChild(tr);
      }
    }
  } catch {
    if (seq !== lbRequestSeq) return;
    lbSummary.textContent = "Unavailable";
    lbStatus.textContent = "Could not load leaderboards right now. Please try again.";
    lbStatus.classList.add("is-error");
    lbStatus.classList.remove("hidden");
  }
}

btnHomeLeaderboards.addEventListener("click", () => {
  openLeaderboardsModal(false);
  btnHomeLeaderboards.blur();
});
btnLobbyLeaderboards.addEventListener("click", () => {
  openLeaderboardsModal(false);
  btnLobbyLeaderboards.blur();
});
btnResultsLeaderboards.addEventListener("click", () => {
  openLeaderboardsModal(true);
  btnResultsLeaderboards.blur();
});
btnLbClose.addEventListener("click", () => {
  closeLeaderboardsModal();
  btnLbClose.blur();
});
btnLbRefresh.addEventListener("click", () => {
  void fetchAndRenderLeaderboards();
  btnLbRefresh.blur();
});
btnLbReset.addEventListener("click", () => {
  resetLbFilters();
  void fetchAndRenderLeaderboards();
  btnLbReset.blur();
});
overlayLeaderboards.addEventListener("click", (e) => {
  if (e.target === overlayLeaderboards) closeLeaderboardsModal();
});
lbTabs.querySelectorAll<HTMLButtonElement>(".lb-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.lbTab as LeaderboardTab | undefined;
    if (!tab || tab === activeLbTab) return;
    activeLbTab = tab;
    if (tab === "solo") lbFilterPowerUps.value = "all";
    syncLbFilterVisibility();
    void fetchAndRenderLeaderboards();
    btn.blur();
  });
});
for (const sel of [lbFilterMap, lbFilterDiff, lbFilterFlow, lbFilterPowerUps]) {
  sel.addEventListener("change", () => {
    void fetchAndRenderLeaderboards();
  });
}

function showScreen(name: ScreenName): void {
  homeBg.setActive(isAnimatedBgScreen(name));
  const changed = currentScreen !== name;
  currentScreen = name;
  if (!changed && !(name === "match" && !game)) {
    return;
  }
  screenHome.classList.toggle("hidden", name !== "home");
  screenLobby.classList.toggle("hidden", name !== "lobby");
  screenVoting.classList.toggle("hidden", name !== "voting");
  screenMatch.classList.toggle("hidden", name !== "match");
  screenResults.classList.toggle("hidden", name !== "results");
  if (name === "match") {
    applyTouchUiClass();
    ensurePhaserGame();
    requestAnimationFrame(() => syncPhaserSize());
  } else if (trayOpen) {
    trayOpen = false;
    touchQuickTray.classList.add("hidden");
    tbtnTray.classList.remove("active");
  }
}

function resetToHome(): void {
  currentState = null;
  lastPhase = "";
  lastLobbySig = "";
  lastVotingStatusSig = "";
  lastResultsSig = "";
  lastKeybarSig = "";
  lastPowerUpHudSig = "";
  lastTraySig = "";
  lastVoiceUiSig = "";
  lastMatchMetaSig = "";
  lastAlivePillSig = "";
  matchAlivePill.classList.add("hidden");
  matchAlivePill.classList.remove("is-duel");
  matchPowerUpBar.classList.add("hidden");
  touchOfferPill.classList.add("hidden");
  trayOpen = false;
  touchQuickTray.classList.add("hidden");
  tbtnTray.classList.remove("active");
  overlayFlowPick.classList.add("hidden");
  chaosTimerPill.classList.add("hidden");
  chaosTimerPill.classList.remove("urgent");
  btnReplayShowcase.classList.add("hidden");
  showcaseFinishedForMatch = false;
  hasInteractedInVoting = false;
  if (pendingShowcaseWaitTimer !== null) {
    window.clearTimeout(pendingShowcaseWaitTimer);
    pendingShowcaseWaitTimer = null;
  }
  videoShowcase.stopAll();
  voice.disconnectAll(false);
  clearTouchPressedStates();
  localFlowPick = "";
  matchScene.reset();
  clearKickConfirm();
  showScreen("home");
}

async function leaveCurrentRoom(): Promise<void> {
  voice.disconnectAll(true);
  const leavePromise = net.leaveRoom();
  resetToHome();
  await leavePromise;
}

function getNickname(): string {
  const name = sanitizeNickname(inputNickname.value, "Player");
  writeLocal(STORAGE_KEYS.NICKNAME, name);
  syncProfileToServer({ nickname: name, videoId: selectedVideoId, themeId: activeThemeId });
  return name;
}

function showHomeError(msg: string): void {
  homeError.textContent = msg;
  homeError.classList.toggle("hidden", !msg);
}

function getInviteUrl(roomCode: string): string {
  return `${lanBaseUrl}/?room=${encodeURIComponent(roomCode)}`;
}

async function updateQrCode(roomCode: string): Promise<void> {
  if (!roomCode) return;
  const inviteUrl = getInviteUrl(roomCode);
  lobbyLanUrl.textContent = inviteUrl;
  const isLocal = lanBaseUrl.includes("localhost") || lanBaseUrl.includes("127.0.0.1");
  lobbyLanNote.textContent = isLocal
    ? "Start on a Wi-Fi network or hotspot to share a LAN address with friends."
    : "Friends on the same network can scan this QR code or open the link.";
  if (qrForCode === inviteUrl) return;
  qrForCode = inviteUrl;
  try {
    const dataUrl = await QRCode.toDataURL(inviteUrl, { width: 160, margin: 1 });
    lobbyQr.src = dataUrl;
  } catch {
    // ignore QR errors
  }
}

function attachNetworkHandlers() {
  return {
    onStateChange: (state: RoomStateView) => {
      if (!net.currentRoom) return;
      currentState = state;
      voice.syncRoomPeers(state, net.sessionId);
      matchScene.syncRoomMeta(state);
      renderForPhase(state);
      if (!overlaySettings.classList.contains("hidden")) {
        renderSettingsVoicePeers(state);
      }
    },
    onWelcome: () => {},
    onMatchStart: () => {
      const me = currentState?.players?.get(net.sessionId);
      localAlive = me ? Boolean(me.alive) : true;
      syncTouchUtilityLabels();
      renderBottomKeybar(true);
    },
    onBoardSync: (msg: { snapshot: Parameters<MatchScene["applyBoardSync"]>[0]; reason: string }) => {
      matchScene.applyBoardSync(msg.snapshot, msg.reason);
      localAlive = msg.snapshot.alive;
      syncTouchUtilityLabels();
      renderBottomKeybar(true);
      if (trayOpen) renderTouchTray(true);
    },
    onLockAck: () => {},
    onGarbageIncoming: (msg: { entry: Parameters<MatchScene["applyIncomingGarbage"]>[0] }) => {
      matchScene.applyIncomingGarbage(msg.entry);
    },
    onAttackBanner: (msg: AttackBannerMessage) => {
      showAttackBanner(msg);
    },
    onSoundboardPlay: (msg: SoundboardPlayMessage) => {
      const isSolo = (currentState?.initialPlayerCount ?? 1) <= 1;
      if (msg.senderId !== net.sessionId || isSolo) {
        audio.playSoundboard(msg.clipId, msg.senderId, msg.clipUrl);
      }
      showSoundboardFeed(msg);
    },
    onItemSpawn: (msg: ItemSpawnMessage) => {
      matchScene.applyItemSpawn(msg);
    },
    onPowerUpEvent: (msg: PowerUpEventMessage) => {
      showPowerUpEventBanner(msg);
      renderPowerUpHud(true);
      matchScene.triggerAbilityFeedback(msg);
      const myId = net.sessionId;
      const def = POWERUPS[msg.powerUpId];
      if ((msg.kind === "collected" || msg.kind === "replaced") && msg.actorId === myId) {
        audio.playSfx("sfx-clear");
      } else if (msg.kind === "blocked") {
        audio.playSfx("sfx-drop");
      } else if (msg.kind === "swap_done") {
        audio.playSfx("sfx-quad");
      } else if (
        msg.kind === "swap_telegraph" ||
        (msg.kind === "used" && def?.category === "sabotage" && msg.targetId === myId)
      ) {
        audio.playSfx("sfx-warning");
      } else if (msg.kind === "used" && msg.actorId === myId) {
        audio.playSfx("sfx-rotate");
      }
    },
    onPlayerEliminated: () => {
      // Eliminated players automatically display the crying emote on their board; only the Winner plays a Victory Video.
    },
    onMatchShowcase: (msg: MatchShowcaseMessage) => {
      if (pendingShowcaseWaitTimer !== null) {
        window.clearTimeout(pendingShowcaseWaitTimer);
        pendingShowcaseWaitTimer = null;
      }
      const hasWinnerVideo = !msg.isSolo && Boolean(msg.winner?.videoUrl);
      if (hasWinnerVideo) {
        if (currentScreen !== "match") {
          showScreen("match");
        }
        videoShowcase.playPostMatchOnBoard(msg);
        btnReplayShowcase.classList.toggle("hidden", !videoShowcase.hasLastShowcase());
        requestAnimationFrame(() => videoShowcase.repositionBoardVideos());
      } else {
        showcaseFinishedForMatch = true;
        btnReplayShowcase.classList.add("hidden");
        if (currentState?.phase === "results") {
          showScreen("results");
          renderResults(currentState);
        }
      }
    },
    onPlayerKicked: (msg: PlayerKickedMessage) => {
      showRoomNotice(`${msg.kickedBy} kicked ${msg.name} from the room.`);
    },
    onVoiceSignal: (msg: VoiceSignalRelayMessage) => {
      void voice.handleSignal(msg);
    },
    onDrop: () => {
      overlayReconnect.classList.remove("hidden");
    },
    onReconnect: () => {
      overlayReconnect.classList.add("hidden");
      voice.rebuildPeers();
      if (currentState) {
        voice.syncRoomPeers(currentState, net.sessionId);
      }
      voice.sendCurrentState(true);
    },
    onLeave: (_code: number, serverClosed: boolean, reason: string) => {
      const wasKicked = net.wasKickedFromRoom();
      const canRejoin = !wasKicked && !net.wasExplicitServerClose() && net.canRetryLastRoom();
      overlayReconnect.classList.add("hidden");
      resetToHome();
      if (serverClosed) {
        setSvgUseHref(overlayClosedIcon, wasKicked ? "ico-user-x" : "ico-wifi-off");
        overlayClosedTitle.textContent = wasKicked ? "Removed from Room" : "Connection Ended";
        overlayClosedMsg.textContent = reason;
        btnClosedRejoin.classList.toggle("hidden", !canRejoin);
        btnClosedRejoin.disabled = false;
        setBtnLabel(btnClosedRejoin, "Try Rejoin Room");
        overlayClosed.classList.remove("hidden");
      }
    },
  };
}

function showAttackBanner(msg: AttackBannerMessage): void {
  const color = PLAYER_COLORS[msg.senderColorIndex % PLAYER_COLORS.length];
  const rowWord = msg.rows === 1 ? "row" : "rows";
  const prefix = msg.isPerfectClear ? "PC! " : msg.isB2B ? "B2B " : "";
  attackBanner.textContent = `${prefix}${msg.senderName} sent ${msg.rows} ${rowWord} to ${msg.targetName}`;
  attackBanner.style.backgroundColor = color;
  attackBanner.style.color = "#ffffff";
  attackBanner.classList.add("visible");
  if (attackBannerTimer) window.clearTimeout(attackBannerTimer);
  attackBannerTimer = window.setTimeout(() => {
    attackBanner.classList.remove("visible");
  }, 2600);
}

function showPowerUpEventBanner(msg: PowerUpEventMessage): void {
  const def = POWERUPS[msg.powerUpId];
  if (!def) return;
  const myId = net.sessionId;
  let text = "";
  let bg = def.color;
  let iconId: string = def.iconId;
  const ampPrefix = msg.amplified ? "AMP · " : "";

  switch (msg.kind) {
    case "collected":
      if (msg.actorId !== myId) return;
      text = `Got ${def.name}! Press E`;
      break;
    case "offer":
      if (msg.actorId !== myId) return;
      text = `${def.name} ready — Q to Swap`;
      break;
    case "replaced":
      if (msg.actorId !== myId) return;
      text = `Swapped to ${def.name} (+100)`;
      break;
    case "kept":
      if (msg.actorId !== myId) return;
      text = `Kept item (+200)`;
      iconId = "ico-pu-shield";
      break;
    case "used":
      text = msg.targetName
        ? `${ampPrefix}${msg.actorName} used ${def.name} on ${msg.targetName}`
        : `${ampPrefix}${msg.actorName} used ${def.name}`;
      break;
    case "blocked":
      text = `${ampPrefix}${msg.actorName} blocked${msg.note ? ` (${msg.note})` : ""}`;
      bg = "#22c55e";
      iconId = "ico-pu-shield";
      break;
    case "cancelled":
      text = `${msg.note || "Power-ups cancelled"}`;
      bg = "#38bdf8";
      iconId = "ico-pu-slowmo";
      break;
    case "overflow":
      text = `${ampPrefix}${msg.actorName} overflowed ${msg.targetName} (${msg.note ?? "+2 rows"})`;
      bg = "#f97316";
      iconId = "ico-pu-surge";
      break;
    case "swap_telegraph":
      text = `${msg.actorName} -> ${msg.targetName}: Board Swap in 1.5s!`;
      bg = "#ef4444";
      iconId = "ico-pu-swap";
      break;
    case "swap_done":
      text = `${msg.actorName} swapped boards with ${msg.targetName}!`;
      bg = "#ef4444";
      iconId = "ico-pu-swap";
      break;
    case "swap_refunded":
      if (msg.actorId !== myId) return;
      text = `Target eliminated — Swap refunded!`;
      iconId = "ico-pu-swap";
      break;
    default:
      return;
  }

  attackBanner.innerHTML = "";
  attackBanner.append(
    makePowerUpSvg(iconId, "#ffffff", "ico ico-sm pu-svg-ico pu-glow"),
    document.createTextNode(text),
  );
  attackBanner.style.backgroundColor = bg;
  attackBanner.style.color = "#ffffff";
  attackBanner.classList.add("visible");
  if (attackBannerTimer) window.clearTimeout(attackBannerTimer);
  attackBannerTimer = window.setTimeout(() => {
    attackBanner.classList.remove("visible");
  }, 2400);
}

function renderPowerUpHud(force = false): void {
  const state = currentState;
  const isPureSolo = (state?.initialPlayerCount ?? 1) <= 1;
  const enabled = Boolean(state && !isPureSolo && state.powerUpsEnabled && (state.phase === "playing" || state.phase === "countdown" || state.phase === "flow_pick"));
  matchPowerUpBar.classList.toggle("hidden", !enabled);
  if (!enabled || !state) {
    if (lastPowerUpHudSig !== "off") {
      lastPowerUpHudSig = "off";
      matchPowerUpBar.classList.remove("has-active-buff", "has-active-debuff");
      matchPowerUpBar.style.removeProperty("--hud-glow");
      powerUpAmpBadge.classList.add("hidden");
      touchOfferPill.classList.add("hidden");
      tbtnPowerUp.classList.add("hidden");
      requestAnimationFrame(() => syncPhaserSize());
    }
    return;
  }

  const isUltra = Boolean(MAPS[state.mapId as MapId]?.isUltra);
  powerUpAmpBadge.classList.toggle("hidden", !isUltra);

  const now = net.serverNow();
  const me = state.players?.get(net.sessionId);
  const heldId = me && isPowerUpId(me.heldPowerUp) ? me.heldPowerUp : "";
  const pendingId = me && isPowerUpId(me.pendingPowerUp) && me.pendingPowerUpExpiresAt > now ? me.pendingPowerUp : "";
  const pendingSec = pendingId && me ? Math.max(1, Math.ceil((me.pendingPowerUpExpiresAt - now) / 1000)) : 0;
  const swapWarnSec = me && me.swapTelegraphEndsAt > now ? Math.max(0.1, (me.swapTelegraphEndsAt - now) / 1000) : 0;
  const immuneSec = me && me.debuffImmuneUntil > now ? Math.ceil((me.debuffImmuneUntil - now) / 1000) : 0;

  const effList: Array<{ id: PowerUpId; sec: number; charges: number }> = [];
  let hasSabotage = false;
  let dominantDebuffColor = "";
  let dominantBuffColor = "";
  if (me?.activeEffects) {
    me.activeEffects.forEach((e) => {
      if (e.expiresAt <= now || !isPowerUpId(e.id)) return;
      const def = POWERUPS[e.id];
      const charges = typeof e.charges === "number" && e.charges > 0 ? e.charges : 1;
      if (def.category === "sabotage") {
        hasSabotage = true;
        if (!dominantDebuffColor) dominantDebuffColor = def.color;
      } else if (!dominantBuffColor) {
        dominantBuffColor = def.color;
      }
      effList.push({ id: e.id, sec: Math.max(1, Math.ceil((e.expiresAt - now) / 1000)), charges });
    });
  }
  if (swapWarnSec > 0) {
    dominantDebuffColor = "#ef4444";
  }

  const showTouchPu = Boolean(me?.alive);
  const sig = `${isUltra}|${heldId}|${pendingId}:${pendingSec}|${swapWarnSec.toFixed(1)}|${hasSabotage}|${immuneSec}|${effList.map((e) => `${e.id}:${e.sec}:${e.charges}`).join(",")}|${showTouchPu}`;
  if (!force && sig === lastPowerUpHudSig) return;
  const wasHidden = lastPowerUpHudSig === "off" || lastPowerUpHudSig === "";
  lastPowerUpHudSig = sig;

  if (dominantDebuffColor) {
    matchPowerUpBar.classList.add("has-active-debuff");
    matchPowerUpBar.classList.remove("has-active-buff");
    matchPowerUpBar.style.setProperty("--hud-glow", dominantDebuffColor);
  } else if (dominantBuffColor) {
    matchPowerUpBar.classList.add("has-active-buff");
    matchPowerUpBar.classList.remove("has-active-debuff");
    matchPowerUpBar.style.setProperty("--hud-glow", dominantBuffColor);
  } else {
    matchPowerUpBar.classList.remove("has-active-buff", "has-active-debuff");
    matchPowerUpBar.style.removeProperty("--hud-glow");
  }

  if (heldId) {
    const def = POWERUPS[heldId];
    btnUsePowerUp.disabled = !me?.alive;
    btnUsePowerUp.classList.add("has-item");
    btnUsePowerUp.style.setProperty("--pu-color", def.color);
    setSvgUseHref(powerUpHeldSvg, def.iconId);
    powerUpHeldSvg.classList.add("pu-glow");
    powerUpHeldName.textContent = def.name;
    tbtnPowerUp.classList.add("has-powerup");
    tbtnPowerUp.style.setProperty("--pu-color", def.color);
    tbtnPowerUp.innerHTML = "";
    tbtnPowerUp.append(
      makePowerUpSvg(def.iconId, def.color, "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(def.shortLabel),
    );
  } else {
    btnUsePowerUp.disabled = true;
    btnUsePowerUp.classList.remove("has-item");
    btnUsePowerUp.style.removeProperty("--pu-color");
    setSvgUseHref(powerUpHeldSvg, "ico-pu-empty");
    powerUpHeldSvg.classList.remove("pu-glow");
    powerUpHeldName.textContent = "No Item";
    tbtnPowerUp.classList.remove("has-powerup");
    tbtnPowerUp.style.removeProperty("--pu-color");
    tbtnPowerUp.textContent = "Item";
  }
  tbtnPowerUp.classList.toggle("hidden", !showTouchPu);

  if (pendingId) {
    const def = POWERUPS[pendingId];
    powerUpOfferPill.classList.remove("hidden");
    powerUpOfferLabel.innerHTML = "";
    powerUpOfferLabel.append(
      makePowerUpSvg(def.iconId, def.color, "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(`${def.name} (${pendingSec}s)`),
    );
    touchOfferPill.classList.remove("hidden");
    touchOfferPill.innerHTML = "";
    touchOfferPill.append(
      makePowerUpSvg(def.iconId, def.color, "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(`Swap to ${def.name}? (${pendingSec}s)`),
    );
  } else {
    powerUpOfferPill.classList.add("hidden");
    touchOfferPill.classList.add("hidden");
  }

  activeEffectsStrip.innerHTML = "";
  if (swapWarnSec > 0 && me) {
    const chip = document.createElement("span");
    chip.className = "effect-chip is-swap-warn";
    chip.style.setProperty("--pu-color", "#ef4444");
    chip.append(
      makePowerUpSvg("ico-pu-swap", "#ffffff", "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(`SWAP ${swapWarnSec.toFixed(1)}s · Shield blocks`),
    );
    activeEffectsStrip.appendChild(chip);
  }
  for (const eff of effList) {
    const def = POWERUPS[eff.id];
    const chip = document.createElement("span");
    chip.className = `effect-chip ${def.category === "defense" ? "is-buff" : "is-debuff"}`;
    chip.style.setProperty("--pu-color", def.color);
    const chargeSuffix = eff.id === "shield" && eff.charges > 1 ? ` ×${eff.charges}` : "";
    chip.append(
      makePowerUpSvg(def.iconId, def.color, "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(`${def.shortLabel}${chargeSuffix} ${eff.sec}s`),
    );
    activeEffectsStrip.appendChild(chip);
  }
  if (!hasSabotage && immuneSec > 0) {
    const chip = document.createElement("span");
    chip.className = "effect-chip is-immune";
    chip.style.setProperty("--pu-color", "#38bdf8");
    chip.append(
      makePowerUpSvg("ico-pu-immune", "#38bdf8", "ico ico-xs pu-svg-ico pu-glow"),
      document.createTextNode(`IMMUNE ${immuneSec}s`),
    );
    activeEffectsStrip.appendChild(chip);
  }

  if (wasHidden) {
    requestAnimationFrame(() => syncPhaserSize());
  }
}

function showSoundboardFeed(msg: SoundboardPlayMessage): void {
  const color = PLAYER_COLORS[msg.senderColorIndex % PLAYER_COLORS.length];
  sbFeed.textContent = `${msg.senderName} · ${msg.clipName}`;
  sbFeed.style.backgroundColor = color;
  sbFeed.style.color = "#ffffff";
  sbFeed.classList.add("visible");
  if (sbFeedTimer) window.clearTimeout(sbFeedTimer);
  sbFeedTimer = window.setTimeout(() => {
    sbFeed.classList.remove("visible");
  }, Math.max(1600, msg.durationMs));
}

function renderForPhase(state: RoomStateView): void {
  const prevPhase = lastPhase;
  if (state.phase !== prevPhase && !state.isSoloRoom) {
    voice.ensureHealthyPlayback();
  }
  if (state.phase === "voting" && prevPhase !== "voting") {
    localVotes.mapId = "";
    localVotes.difficultyId = "";
    localVotes.attackMode = "";
    localVotes.flowMode = "";
    localVotes.powerUps = "";
    localVotes.botCount = null;
    lastVotingStatusSig = "";
    hasInteractedInVoting = false;
  }
  if (state.phase === "flow_pick" && prevPhase !== "flow_pick") {
    localFlowPick = "";
  }
  if (
    state.phase === "playing" ||
    (state.phase === "countdown" && state.countdownKind !== "flow")
  ) {
    showcaseFinishedForMatch = false;
    if (pendingShowcaseWaitTimer !== null) {
      window.clearTimeout(pendingShowcaseWaitTimer);
      pendingShowcaseWaitTimer = null;
    }
  }
  if (state.phase !== "results" && pendingShowcaseWaitTimer !== null) {
    window.clearTimeout(pendingShowcaseWaitTimer);
    pendingShowcaseWaitTimer = null;
  }
  lastPhase = state.phase;

  if (state.phase !== "flow_pick") {
    overlayFlowPick.classList.add("hidden");
  }
  if (state.phase === "lobby" || state.phase === "voting" || state.phase === "countdown") {
    videoShowcase.stopAll();
    btnReplayShowcase.classList.add("hidden");
  }
  if (state.phase !== "playing") {
    clearTouchPressedStates();
  }
  if (state.phase !== "lobby" && state.phase !== "results") {
    clearKickConfirm();
  }
  renderVoiceUi(voice.getSnapshot());

  switch (state.phase) {
    case "lobby":
      showScreen("lobby");
      renderLobby(state);
      break;
    case "voting":
      showScreen("voting");
      renderVoting(state);
      break;
    case "countdown":
    case "playing":
      showScreen("match");
      renderMatchChrome(state);
      break;
    case "flow_pick":
      showScreen("match");
      renderMatchChrome(state);
      overlayFlowPick.classList.remove("hidden");
      renderFlowPick(state);
      break;
    case "results": {
      renderResults(state);
      const shouldHold =
        videoShowcase.isPostMatchActive() ||
        (Boolean(state.hasShowcase) &&
          !showcaseFinishedForMatch &&
          (prevPhase === "playing" || (prevPhase === "results" && currentScreen === "match")));
      if (shouldHold) {
        if (currentScreen !== "match") {
          showScreen("match");
        }
        if (!videoShowcase.isPostMatchActive() && pendingShowcaseWaitTimer === null) {
          pendingShowcaseWaitTimer = window.setTimeout(() => {
            pendingShowcaseWaitTimer = null;
            if (!videoShowcase.isPostMatchActive()) {
              showcaseFinishedForMatch = true;
              if (currentState?.phase === "results") {
                showScreen("results");
                renderResults(currentState);
              }
            }
          }, 1500);
        }
      } else {
        showScreen("results");
      }
      break;
    }
  }
}

function getSortedPlayers(state: RoomStateView): PlayerStateView[] {
  const list: PlayerStateView[] = [];
  if (!state?.players) return list;
  state.players.forEach((p) => list.push(p));
  list.sort((a, b) => a.seatIndex - b.seatIndex);
  return list;
}

function renderLobby(state: RoomStateView): void {
  const code = state.roomCode || net.roomCode;
  lobbyRoomCode.textContent = code;
  void updateQrCode(code);

  const players = getSortedPlayers(state);
  const myId = net.sessionId;
  const meInLobby = state.players.get(myId);
  const amHost = Boolean(meInLobby?.isHost) && !state.isSoloRoom;
  const sig = `${code}|${amHost}|${armedKickSessionId}|${players.map((p) => `${p.sessionId}:${p.name}:${p.colorIndex}:${p.isHost}:${p.ready}:${p.videoId}:${p.voiceJoined}:${p.voiceMuted}:${p.voiceSpeaking}:${voice.isPeerMuted(p.sessionId)}`).join(",")}`;
  if (sig === lastLobbySig) return;
  lastLobbySig = sig;

  if (meInLobby?.videoId && meInLobby.videoId !== selectedVideoId) {
    selectedVideoId = meInLobby.videoId;
    writeLocal(STORAGE_KEYS.VIDEO_PREF, selectedVideoId);
    renderVideoPickerSelection();
  }

  lobbyPlayerCount.textContent = `${players.length} / 8`;
  lobbyPlayers.innerHTML = "";
  lobbyVideoSelect.value = selectedVideoId;

  let me: PlayerStateView | null = null;

  for (const p of players) {
    if (p.sessionId === myId) me = p;
    const li = document.createElement("li");
    li.className = "player-item";
    if (p.ready) li.classList.add("is-ready");
    const left = document.createElement("div");
    left.className = "player-item-left";
    left.appendChild(makePlayerAvatar(p.name, p.colorIndex));
    const name = document.createElement("span");
    name.className = "player-name-text";
    name.textContent = p.name;
    left.appendChild(name);
    if (p.isHost) {
      const host = document.createElement("span");
      host.className = "badge-host";
      host.appendChild(makeIconSvg("ico-crown", "ico ico-xs"));
      host.appendChild(document.createTextNode("HOST"));
      left.appendChild(host);
    }
    if (p.sessionId === myId) {
      const you = document.createElement("span");
      you.className = "badge-you";
      you.textContent = "(you)";
      left.appendChild(you);
    }
    if (mediaCatalog.videos.length > 0) {
      const vTag = document.createElement("span");
      vTag.className = "video-tag";
      vTag.appendChild(makeIconSvg("ico-film", "ico ico-xs"));
      vTag.appendChild(document.createTextNode(getVideoDisplayLabel(p.videoId)));
      left.appendChild(vTag);
    }

    const right = document.createElement("div");
    right.className = "player-voice-wrap";
    if (p.voiceJoined) {
      const vPill = document.createElement("span");
      vPill.className = `player-voice-pill ${
        p.voiceSpeaking ? "is-speaking" : p.voiceMuted ? "is-muted" : "is-live"
      }`;
      const vDot = document.createElement("span");
      vDot.className = `voice-dot ${p.voiceSpeaking ? "is-speaking" : ""}`;
      vPill.append(
        vDot,
        document.createTextNode(p.voiceSpeaking ? "Speaking" : p.voiceMuted ? "Muted" : "Live"),
      );
      right.appendChild(vPill);

      if (p.sessionId !== myId) {
        const pMuted = voice.isPeerMuted(p.sessionId);
        const mBtn = document.createElement("button");
        mBtn.type = "button";
        mBtn.className = `icon-btn peer-mute-btn ${pMuted ? "muted" : ""}`;
        mBtn.textContent = pMuted ? "Unmute" : "Mute";
        mBtn.title = pMuted ? `Unmute ${p.name}` : `Mute ${p.name}`;
        mBtn.addEventListener("click", () => {
          voice.togglePeerMute(p.sessionId);
          lastLobbySig = "";
          renderLobby(state);
          mBtn.blur();
        });
        right.appendChild(mBtn);
      }
    }

    const badge = document.createElement("span");
    badge.className = `badge ${p.ready ? "badge-ready" : "badge-waiting"}`;
    badge.textContent = p.ready ? "Ready" : "Waiting";
    right.appendChild(badge);

    if (amHost && p.sessionId !== myId && !p.isBot) {
      const armed = armedKickSessionId === p.sessionId;
      const kickBtn = document.createElement("button");
      kickBtn.type = "button";
      kickBtn.className = `icon-btn kick-btn${armed ? " is-armed" : ""}`;
      kickBtn.title = armed ? `Click again to kick ${p.name}` : `Kick ${p.name} from room`;
      kickBtn.setAttribute(
        "aria-label",
        armed ? `Confirm kick ${p.name}` : `Kick ${p.name} from room`,
      );
      kickBtn.appendChild(makeIconSvg("ico-user-x", "ico ico-xs"));
      kickBtn.appendChild(document.createTextNode(armed ? "Kick?" : "Kick"));
      kickBtn.addEventListener("click", () => {
        triggerKickButton(p.sessionId, state);
        kickBtn.blur();
      });
      right.appendChild(kickBtn);
    }

    li.appendChild(left);
    li.appendChild(right);
    lobbyPlayers.appendChild(li);
  }

  const ready = Boolean(me?.ready);
  setBtnLabel(btnReady, ready ? "Not Ready" : "Ready");
  btnReady.classList.toggle("is-ready", ready);
}

function buildVoteGroupDom(
  container: HTMLElement,
  field: "voteMap" | "voteDifficulty" | "voteAttackMode" | "voteFlowMode",
  options: Array<{ id: string; title: string; desc: string; badge?: string }>,
  onPick: (id: string) => void,
): void {
  container.innerHTML = "";
  const map = voteOptionRefs[field];
  map.clear();

  for (const opt of options) {
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "vote-option";
    btn.dataset.optionId = opt.id;

    const head = document.createElement("div");
    head.className = "vote-option-head";
    const title = document.createElement("span");
    title.textContent = opt.title;
    if (opt.badge) {
      const b = document.createElement("span");
      b.className = "vote-ultra-badge";
      b.textContent = opt.badge;
      title.appendChild(b);
    }

    const meta = document.createElement("span");
    meta.className = "vote-option-meta";
    const pickedMark = document.createElement("span");
    pickedMark.className = "vote-picked-mark";
    pickedMark.textContent = "✓";
    const countEl = document.createElement("span");
    countEl.className = "muted";
    meta.appendChild(pickedMark);
    meta.appendChild(countEl);

    head.appendChild(title);
    head.appendChild(meta);

    const desc = document.createElement("div");
    desc.className = "vote-option-desc";
    desc.textContent = opt.desc;

    const tagsEl = document.createElement("div");
    tagsEl.className = "voter-tags";

    btn.appendChild(head);
    btn.appendChild(desc);
    btn.appendChild(tagsEl);

    btn.addEventListener("click", () => {
      audio.unlock();
      hasInteractedInVoting = true;
      onPick(opt.id);
      if (currentState?.phase === "voting") {
        renderVoting(currentState);
      }
      btn.blur();
    });

    container.appendChild(btn);
    map.set(opt.id, { btn, countEl, tagsEl, lastTagsSig: "" });
  }
}

function initVotingDom(): void {
  buildVoteGroupDom(
    voteMaps,
    "voteMap",
    MAP_ORDER.map((id) => ({
      id,
      title: MAPS[id].label,
      desc: MAPS[id].description,
      badge: MAPS[id].isUltra ? "1.5×" : undefined,
    })),
    (mapId) => {
      localVotes.mapId = mapId;
      net.sendVote({ mapId: mapId as MapId });
    },
  );

  buildVoteGroupDom(
    voteDifficulties,
    "voteDifficulty",
    DIFFICULTY_ORDER.map((id) => ({
      id,
      title: DIFFICULTIES[id].label,
      desc: `Speeds up every ${DIFFICULTIES[id].speedUpIntervalSec}s · ${DIFFICULTIES[id].nextCount} next`,
    })),
    (difficultyId) => {
      localVotes.difficultyId = difficultyId;
      net.sendVote({ difficultyId: difficultyId as DifficultyId });
    },
  );

  buildVoteGroupDom(
    voteModes,
    "voteAttackMode",
    ATTACK_MODES.map((id) => ({
      id,
      title: ATTACK_MODE_LABELS[id].label,
      desc: ATTACK_MODE_LABELS[id].description,
    })),
    (attackMode) => {
      const players = currentState ? getSortedPlayers(currentState).filter((p) => p.connected && !p.isBot) : [];
      const effectiveBots = currentState?.isSoloRoom ? (localVotes.botCount ?? currentState.botCount ?? 0) : 0;
      const hasOpponents = currentState?.isSoloRoom ? effectiveBots > 0 : players.length > 1;
      if (!hasOpponents) return;
      localVotes.attackMode = attackMode;
      net.sendVote({ attackMode: attackMode as AttackMode });
    },
  );

  buildVoteGroupDom(
    voteFlows,
    "voteFlowMode",
    FLOW_MODES.map((id) => ({
      id,
      title: FLOW_MODE_LABELS[id].label,
      desc: FLOW_MODE_LABELS[id].description,
    })),
    (flowMode) => {
      localVotes.flowMode = flowMode;
      net.sendVote({ flowMode: flowMode as FlowMode });
    },
  );
}
initVotingDom();

function initFlowPickDom(): void {
  flowPickOptions.innerHTML = "";
  flowPickRefs.clear();

  for (const dir of FLOW_DIRECTIONS) {
    const info = FLOW_DIRECTION_INFO[dir];
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = "flow-pick-option";
    btn.dataset.direction = dir;

    const top = document.createElement("div");
    top.className = "flow-pick-option-top";
    const arrow = document.createElement("span");
    arrow.className = "flow-pick-arrow";
    arrow.textContent = info.arrow;
    const badgeEl = document.createElement("span");
    badgeEl.className = "flow-pick-badge";
    badgeEl.textContent = "PICK";
    top.appendChild(arrow);
    top.appendChild(badgeEl);

    const label = document.createElement("div");
    label.className = "flow-pick-label";
    label.textContent = info.label;

    const desc = document.createElement("div");
    desc.className = "flow-pick-desc";
    desc.textContent = info.description;

    const tagsEl = document.createElement("div");
    tagsEl.className = "voter-tags";

    btn.appendChild(top);
    btn.appendChild(label);
    btn.appendChild(desc);
    btn.appendChild(tagsEl);

    btn.addEventListener("click", () => {
      audio.unlock();
      if (!currentState || currentState.phase !== "flow_pick") return;
      if (currentState.activeFlow === dir || !localAlive) return;
      localFlowPick = dir;
      net.sendFlowPick(dir);
      renderFlowPick(currentState);
      btn.blur();
    });

    flowPickOptions.appendChild(btn);
    flowPickRefs.set(dir, { btn, badgeEl, tagsEl, lastTagsSig: "" });
  }
}
initFlowPickDom();

function syncVotingTimerUi(state: RoomStateView): void {
  const rem = Math.max(0, state.phaseEndsAt - net.serverNow());
  const sec = Math.ceil(rem / 1000);
  votingTimer.textContent = `${sec}s`;
  votingTimer.parentElement?.classList.toggle("urgent", sec <= 5 && sec > 0);
  votingProgress.style.width = `${Math.min(100, Math.max(0, (rem / 20_000) * 100))}%`;
}

function syncFlowPickTimerUi(state: RoomStateView): void {
  const rem = Math.max(0, state.phaseEndsAt - net.serverNow());
  const sec = Math.ceil(rem / 1000);
  flowPickTimer.textContent = `${sec}s`;
  flowPickTimer.parentElement?.classList.toggle("urgent", sec <= 3 && sec > 0);
  flowPickProgress.style.width = `${Math.min(100, Math.max(0, (rem / FLOW_PICK_DURATION_MS) * 100))}%`;
}

function syncChaosTimerPill(state: RoomStateView): void {
  const isChaos =
    state.flowMode === "chaos" &&
    (state.phase === "playing" || state.phase === "countdown" || state.phase === "flow_pick");
  chaosTimerPill.classList.toggle("hidden", !isChaos);
  if (!isChaos) {
    chaosTimerPill.classList.remove("urgent");
    return;
  }

  if (state.phase === "flow_pick") {
    chaosTimerPill.textContent = "✦ PICKING";
    chaosTimerPill.classList.remove("urgent");
    return;
  }
  if (state.phase === "countdown") {
    if (state.countdownKind === "flow") {
      chaosTimerPill.textContent = "✦ SHIFTING";
    } else {
      chaosTimerPill.textContent = `✦ ${Math.ceil(CHAOS_SHIFT_INTERVAL_MS / 1000)}s`;
    }
    chaosTimerPill.classList.remove("urgent");
    return;
  }

  if (state.nextFlowShiftAt > 0) {
    const sec = Math.max(0, Math.ceil((state.nextFlowShiftAt - net.serverNow()) / 1000));
    chaosTimerPill.textContent = `✦ ${sec}s`;
    chaosTimerPill.classList.toggle("urgent", sec <= 5);
  } else {
    chaosTimerPill.textContent = `✦ ${Math.ceil(CHAOS_SHIFT_INTERVAL_MS / 1000)}s`;
    chaosTimerPill.classList.remove("urgent");
  }
}

function renderFlowPick(state: RoomStateView): void {
  syncFlowPickTimerUi(state);
  const activeFlow = (state.activeFlow || "down") as FlowDirection;
  if (state.flowTriggerReason === "timer") {
    flowPickTriggerDot.style.background = "#f2c14e";
    flowPickTriggerText.textContent = "CHAOS TIMER · TIME TO SHIFT";
  } else {
    const triggerName = state.flowTriggerName || "Someone";
    const triggerColor = PLAYER_COLORS[(state.flowTriggerColorIndex || 0) % PLAYER_COLORS.length];
    flowPickTriggerDot.style.background = triggerColor;
    flowPickTriggerText.textContent = `QUAD HIT BY ${triggerName} · CHAOS SHIFT`;
  }

  const players = getSortedPlayers(state).filter((p) => p.connected && p.alive);
  const myId = net.sessionId;
  const me = state.players.get(myId);
  const canVote = Boolean(me?.alive ?? localAlive);
  const myPick = localFlowPick || me?.voteFlowPick || "";

  flowPickSubtitle.textContent = canVote
    ? `Pick the next direction (ties break at random). Currently: ${FLOW_DIRECTION_INFO[activeFlow].label}.`
    : `You are eliminated — watching players pick the next direction.`;

  for (const dir of FLOW_DIRECTIONS) {
    const ref = flowPickRefs.get(dir);
    if (!ref) continue;
    const isCurrent = dir === activeFlow;
    const isSelected = !isCurrent && myPick === dir;
    ref.btn.disabled = isCurrent || !canVote;
    ref.btn.classList.toggle("selected", isSelected);
    ref.badgeEl.textContent = isCurrent ? "CURRENT" : isSelected ? "✓ VOTE" : "PICK";

    const voters = players.filter((p) => {
      if (p.sessionId === myId && myPick) return myPick === dir;
      return p.voteFlowPick === dir;
    });
    const tagsSig = voters.map((v) => `${v.sessionId}:${v.name}:${v.colorIndex}`).join(",");
    if (tagsSig !== ref.lastTagsSig) {
      ref.lastTagsSig = tagsSig;
      ref.tagsEl.innerHTML = "";
      for (const v of voters) {
        const tag = document.createElement("span");
        tag.className = "voter-tag";
        tag.style.background = PLAYER_COLORS[v.colorIndex % PLAYER_COLORS.length];
        tag.textContent = v.name;
        ref.tagsEl.appendChild(tag);
      }
    }
  }
}

function updateVoteGroupDom(
  field: "voteMap" | "voteDifficulty" | "voteAttackMode" | "voteFlowMode",
  myVote: string,
  players: PlayerStateView[],
  isSolo: boolean,
): void {
  const refs = voteOptionRefs[field];
  const myId = net.sessionId;
  const disabled = isSolo && field === "voteAttackMode";
  for (const [optId, ref] of refs) {
    ref.btn.disabled = disabled;
    if (disabled) {
      ref.btn.classList.remove("selected");
      ref.countEl.textContent = "";
      if (ref.lastTagsSig !== "") {
        ref.lastTagsSig = "";
        ref.tagsEl.innerHTML = "";
      }
      continue;
    }

    const isSelected = myVote === optId;
    ref.btn.classList.toggle("selected", isSelected);

    const voters = players.filter((p) => {
      if (p.sessionId === myId && myVote) {
        return myVote === optId;
      }
      return p[field] === optId;
    });

    ref.countEl.textContent = !isSolo && voters.length > 0 ? String(voters.length) : "";

    const tagsSig = voters.map((v) => `${v.sessionId}:${v.name}:${v.colorIndex}`).join(",");
    if (tagsSig !== ref.lastTagsSig) {
      ref.lastTagsSig = tagsSig;
      ref.tagsEl.innerHTML = "";
      for (const v of voters) {
        const tag = document.createElement("span");
        tag.className = "voter-tag";
        tag.style.background = PLAYER_COLORS[v.colorIndex % PLAYER_COLORS.length];
        tag.textContent = v.name;
        ref.tagsEl.appendChild(tag);
      }
    }
  }
}

function updateColumnStatus(el: HTMLElement, picked: boolean, optionalLabel?: string): void {
  if (picked) {
    el.textContent = "✓ Picked";
    el.classList.add("picked");
  } else {
    el.textContent = optionalLabel ?? "Choose 1";
    el.classList.remove("picked");
  }
}

function renderVoting(state: RoomStateView): void {
  syncVotingTimerUi(state);
  const players = getSortedPlayers(state).filter((p) => p.connected && !p.isBot);
  const me = state.players.get(net.sessionId);
  const isSoloRoom = Boolean(state.isSoloRoom);
  const isSolo = isSoloRoom || players.length <= 1;
  const effectiveBotCount = isSoloRoom ? (localVotes.botCount ?? state.botCount ?? 0) : 0;
  const hasOpponents = isSoloRoom ? effectiveBotCount > 0 : players.length > 1;

  const myMap = localVotes.mapId || me?.voteMap || "";
  const myDiff = localVotes.difficultyId || me?.voteDifficulty || "";
  const myMode = localVotes.attackMode || me?.voteAttackMode || "";
  const myFlow = localVotes.flowMode || me?.voteFlowMode || "";
  const myPowerUps = localVotes.powerUps || me?.votePowerUps || "";

  const diffLabel = DIFFICULTIES[(myDiff || state.difficultyId || "normal") as DifficultyId]?.label ?? "Normal";

  votingTitle.textContent = isSolo ? "Choose Practice Settings" : "Vote for Match Settings";
  votingSubtitle.textContent = isSolo
    ? effectiveBotCount > 0
      ? `Practice vs ${effectiveBotCount} ${diffLabel} ${effectiveBotCount === 1 ? "bot" : "bots"} — Attack Mode & Power-Ups enabled.`
      : "Pick a Map, Difficulty, and Flow, or add Practice Bots below."
    : "Pick one choice in each column. Most votes wins; ties break at random.";

  votingSoloActions.classList.toggle("hidden", !isSolo);
  voteGroupBots.classList.toggle("hidden", !isSoloRoom);
  if (isSoloRoom) {
    voteStatusBots.textContent =
      effectiveBotCount === 0
        ? "Off · pure 1P scoring"
        : `${effectiveBotCount} ${effectiveBotCount === 1 ? "Bot" : "Bots"} · ${diffLabel} AI · unlocks Attack Mode & Power-Ups`;
    voteBotsContainer.querySelectorAll<HTMLButtonElement>(".bot-count-btn").forEach((btn) => {
      const val = Number(btn.dataset.bots);
      btn.classList.toggle("selected", val === effectiveBotCount);
    });
    setBtnLabel(
      btnVoteStart,
      effectiveBotCount > 0
        ? `Start vs ${effectiveBotCount} ${effectiveBotCount === 1 ? "Bot" : "Bots"}`
        : "Start Practice",
    );
  }

  voteGroupPowerUps.classList.toggle("hidden", !hasOpponents);
  if (hasOpponents) {
    voteStatusPowerUps.textContent =
      myPowerUps === "on"
        ? "✓ You voted On"
        : myPowerUps === "off"
          ? "✓ You voted Off"
          : "Optional · defaults Off";
    votePowerUpsContainer.querySelectorAll<HTMLButtonElement>(".powerup-vote-btn").forEach((btn) => {
      const val = btn.dataset.powerups;
      btn.classList.toggle("selected", myPowerUps === val);
      const tagsEl = btn.querySelector<HTMLElement>(".pv-tags");
      if (tagsEl) {
        const voters = players.filter((p) => {
          const pv = p.sessionId === net.sessionId && myPowerUps ? myPowerUps : p.votePowerUps;
          return pv === val;
        });
        tagsEl.innerHTML = "";
        for (const v of voters) {
          const tag = document.createElement("span");
          tag.className = "voter-tag";
          tag.style.background = PLAYER_COLORS[v.colorIndex % PLAYER_COLORS.length];
          tag.textContent = v.name;
          tagsEl.appendChild(tag);
        }
      }
    });
  }
  const hasPrefilledAll = Boolean(
    me?.voteMap && me?.voteDifficulty && me?.voteAttackMode && me?.voteFlowMode,
  );
  votingGroupActions.classList.toggle("hidden", isSolo || hasInteractedInVoting || !hasPrefilledAll);
  voteGroupMode.classList.toggle("solo-muted", !hasOpponents);

  updateColumnStatus(voteStatusMap, Boolean(myMap));
  updateColumnStatus(voteStatusDiff, Boolean(myDiff));
  updateColumnStatus(voteStatusMode, hasOpponents && Boolean(myMode), !hasOpponents ? "Solo (scoring)" : "Choose 1");
  updateColumnStatus(voteStatusFlow, Boolean(myFlow));

  updateVoteGroupDom("voteMap", myMap, players, !hasOpponents);
  updateVoteGroupDom("voteDifficulty", myDiff, players, !hasOpponents);
  updateVoteGroupDom("voteAttackMode", myMode, players, !hasOpponents);
  updateVoteGroupDom("voteFlowMode", myFlow, players, !hasOpponents);

  const myId = net.sessionId;
  const statusList = players.map((p) => {
    const vMap = p.sessionId === myId && myMap ? myMap : p.voteMap;
    const vDiff = p.sessionId === myId && myDiff ? myDiff : p.voteDifficulty;
    const vMode = p.sessionId === myId && myMode ? myMode : p.voteAttackMode;
    const vFlow = p.sessionId === myId && myFlow ? myFlow : p.voteFlowMode;
    const doneCount = (vMap ? 1 : 0) + (vDiff ? 1 : 0) + (vMode ? 1 : 0) + (vFlow ? 1 : 0);
    return { p, doneCount };
  });

  const statusSig = `${isSolo}|${statusList.map((s) => `${s.p.sessionId}:${s.p.name}:${s.p.colorIndex}:${s.doneCount}`).join(",")}`;
  if (statusSig !== lastVotingStatusSig) {
    lastVotingStatusSig = statusSig;
    votingStatusBar.innerHTML = "";
    if (!isSolo) {
      for (const { p, doneCount } of statusList) {
        const chip = document.createElement("span");
        chip.className = `vote-player-chip ${doneCount === 4 ? "done" : ""}`;
        const dot = document.createElement("span");
        dot.className = "color-dot";
        dot.style.background = PLAYER_COLORS[p.colorIndex % PLAYER_COLORS.length];
        const label = document.createElement("span");
        label.textContent = doneCount === 4 ? `${p.name} ✓` : `${p.name} ${doneCount}/4`;
        chip.appendChild(dot);
        chip.appendChild(label);
        votingStatusBar.appendChild(chip);
      }
    }
  }
}

function syncMatchAlivePill(state: RoomStateView): void {
  let totalCount = 0;
  let aliveCount = 0;
  if (state.players) {
    state.players.forEach((p) => {
      totalCount += 1;
      if (p.alive) aliveCount += 1;
    });
  }
  const show = (state.initialPlayerCount ?? 1) > 1 && totalCount > 1;
  const sig = show ? `${aliveCount}/${totalCount}` : "off";
  if (sig === lastAlivePillSig) return;
  lastAlivePillSig = sig;
  if (!show) {
    matchAlivePill.classList.add("hidden");
    matchAlivePill.classList.remove("is-duel");
    return;
  }
  const isDuel = aliveCount === 2 && totalCount > 2;
  matchAlivePill.textContent = isDuel ? "1v1 · 2 Alive" : `${aliveCount} / ${totalCount} Alive`;
  matchAlivePill.classList.toggle("is-duel", isDuel);
  matchAlivePill.classList.remove("hidden");
}

function renderMatchChrome(state: RoomStateView): void {
  const activeFlow = (state.activeFlow || "down") as FlowDirection;
  const metaSig = `${state.mapId}|${state.difficultyId}|${state.attackMode}|${state.flowMode}|${activeFlow}|${state.initialPlayerCount}|${state.powerUpsEnabled}|${state.botCount ?? 0}`;
  if (metaSig !== lastMatchMetaSig) {
    lastMatchMetaSig = metaSig;
    const mapLabel = MAPS[state.mapId as MapId]?.label ?? "Standard";
    const diffLabel = DIFFICULTIES[state.difficultyId as DifficultyId]?.label ?? "Normal";
    const modeLabel =
      (state.initialPlayerCount ?? 1) <= 1
        ? "Practice"
        : ATTACK_MODE_LABELS[state.attackMode as AttackMode]?.label ?? "Everyone";
    const flowLabel =
      state.flowMode === "chaos"
        ? `Chaos (${FLOW_DIRECTION_INFO[activeFlow].arrow})`
        : FLOW_DIRECTION_INFO[activeFlow].shortLabel;
    const botSuffix =
      state.isSoloRoom && (state.botCount ?? 0) > 0
        ? ` · ${state.botCount} ${state.botCount === 1 ? "Bot" : "Bots"}`
        : "";
    const puSuffix = state.powerUpsEnabled && (state.initialPlayerCount ?? 1) > 1 ? " · Items" : "";
    const ampSuffix = MAPS[state.mapId as MapId]?.isUltra ? " · AMP" : "";
    matchMetaPill.textContent = `${mapLabel} · ${diffLabel} · ${modeLabel} · ${flowLabel}${botSuffix}${puSuffix}${ampSuffix}`;
    syncTouchControlsForFlow(activeFlow);
  }
  syncMatchAlivePill(state);
  syncChaosTimerPill(state);
  renderPowerUpHud(false);

  const me = state.players?.get(net.sessionId);
  if (me) {
    const nextAlive = Boolean(me.alive);
    if (nextAlive !== localAlive) {
      localAlive = nextAlive;
      syncTouchUtilityLabels();
    }
  }
  renderBottomKeybar(false);
  if (trayOpen) renderTouchTray(false);
}

function renderBottomKeybar(force = false): void {
  const now = net.serverNow();
  const me = currentState?.players?.get(net.sessionId);
  const loadout = audio.soundboardLoadout;
  const cdSec = localAlive && me && now < me.soundCooldownUntil
    ? Math.ceil((me.soundCooldownUntil - now) / 1000)
    : 0;
  const emoteLocked = !localAlive && Boolean(me && now < me.emoteExpiresAt);
  const isTarget = currentState?.attackMode === "target" && (currentState?.initialPlayerCount ?? 1) > 1;
  const sig = `${localAlive}|${cdSec}|${emoteLocked}|${isTarget}|${loadout.join(",")}`;
  if (!force && sig === lastKeybarSig) return;
  lastKeybarSig = sig;

  keybarItems.innerHTML = "";
  if (localAlive) {
    const onCooldown = cdSec > 0;
    for (let i = 0; i < loadout.length; i++) {
      const clipId = loadout[i];
      const clipName = audio.getSoundboardDisplayName(clipId);
      if (!clipName) continue;
      const chip = document.createElement("span");
      chip.className = `key-chip ${onCooldown ? "cooldown" : ""}`;
      const knum = document.createElement("span");
      knum.className = "knum";
      knum.textContent = keybindings.getSoundboardLabel(i);
      chip.appendChild(knum);
      chip.appendChild(document.createTextNode(clipName));
      keybarItems.appendChild(chip);
    }
    if (loadout.length === 0) {
      const empty = document.createElement("span");
      empty.className = "keybar-hint";
      empty.textContent = "No sounds selected — open Settings to pick up to 10";
      keybarItems.appendChild(empty);
    }
    const targetKey = keybindings.getActionLabel("cycleTarget");
    keybarHint.textContent = onCooldown
      ? `Sound cooldown: ${cdSec}s`
      : isTarget
        ? `${targetKey} / Click: Target`
        : "Soundboard";
  } else {
    for (const emote of EMOTES) {
      const chip = document.createElement("span");
      chip.className = `key-chip emote-mode ${emoteLocked ? "cooldown" : ""}`;
      const knum = document.createElement("span");
      knum.className = "knum";
      knum.textContent = emote.key;
      chip.appendChild(knum);
      chip.appendChild(document.createTextNode(emote.label));
      keybarItems.appendChild(chip);
    }
    const isPureSolo = (currentState?.initialPlayerCount ?? 1) <= 1;
    keybarHint.textContent =
      !isPureSolo && me && me.placement > 0
        ? `${formatOrdinal(me.placement)} Place — 1–9: Emotes`
        : "ELIMINATED — 1–9: Emotes";
  }
}

function formatDuration(ms: number): string {
  const sec = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function renderResults(state: RoomStateView): void {
  const isSoloRoom = Boolean(state.isSoloRoom);
  const isPureSolo = (state.initialPlayerCount ?? 1) <= 1;
  const isSolo = isPureSolo;
  const players = getSortedPlayers(state);
  players.sort((a, b) => {
    const ra = a.placement || 99;
    const rb = b.placement || 99;
    if (ra !== rb) return ra - rb;
    if (b.score !== a.score) return b.score - a.score;
    if (b.linesCleared !== a.linesCleared) return b.linesCleared - a.linesCleared;
    return b.survivalMs - a.survivalMs;
  });

  const me = state.players.get(net.sessionId);
  btnPaSame.classList.toggle("is-selected", me?.playAgainVote === "same");
  btnPaRevote.classList.toggle(
    "is-selected",
    me?.playAgainVote === "revote" || me?.playAgainVote === "yes",
  );
  btnPaNo.classList.toggle("is-selected", me?.playAgainVote === "no");
  resultsTimer.textContent = `${Math.ceil(Math.max(0, state.phaseEndsAt - net.serverNow()) / 1000)}s`;

  const prevMapLabel = MAPS[state.mapId as MapId]?.label ?? "Standard";
  const prevDiffLabel = DIFFICULTIES[state.difficultyId as DifficultyId]?.label ?? "Normal";
  const prevModeLabel = ATTACK_MODE_LABELS[state.attackMode as AttackMode]?.label ?? "Everyone";
  const prevFlowLabel = FLOW_MODE_LABELS[state.flowMode as FlowMode]?.label ?? "Normal ↓";
  const botCount = state.isSoloRoom ? (state.botCount ?? 0) : 0;
  const chipLabels = isSolo
    ? [prevMapLabel, prevDiffLabel, prevFlowLabel]
    : [
        prevMapLabel,
        prevDiffLabel,
        prevModeLabel,
        prevFlowLabel,
        ...(botCount > 0 ? [`${botCount} ${botCount === 1 ? "Bot" : "Bots"}`] : []),
        state.powerUpsEnabled ? "Power-Ups On" : "Power-Ups Off",
      ];
  resultsPrevSettings.innerHTML = "";
  const prevTitle = document.createElement("span");
  prevTitle.className = "setting-chip-label";
  prevTitle.textContent = "Last Match";
  resultsPrevSettings.appendChild(prevTitle);
  for (const label of chipLabels) {
    const chip = document.createElement("span");
    chip.className = "setting-chip";
    chip.textContent = label;
    resultsPrevSettings.appendChild(chip);
  }

  const amHostInResults = Boolean(me?.isHost) && !isSoloRoom;
  const sig = `${net.sessionId}|${isSolo}|${amHostInResults}|${armedKickSessionId}|${state.winnerId}|${state.winnerName}|${state.mapId}|${state.difficultyId}|${state.attackMode}|${state.flowMode}|${players.map((p) => `${p.sessionId}:${p.name}:${p.placement}:${p.linesCleared}:${p.rowsSent}:${p.score}:${p.survivalMs}:${p.playAgainVote}:${p.connected}`).join(",")}`;
  if (sig === lastResultsSig) return;
  lastResultsSig = sig;

  const totalPlayers = players.length;
  const myPlace = me?.placement || (state.winnerId === net.sessionId ? 1 : 0);

  resultsHero.className = "results-hero";
  if (isSolo) {
    resultsHero.classList.add("is-solo");
    setHeroIcon("ico-target");
    resultsRankBadge.textContent = "SOLO PRACTICE";
    resultsTitle.textContent = "Practice Complete";
    resultsSubtitle.textContent = `Final Score: ${(me?.score ?? 0).toLocaleString()} · ${me?.linesCleared ?? 0} lines · ${formatDuration(me?.survivalMs ?? 0)}`;
  } else if (me && (myPlace === 1 || state.winnerId === net.sessionId)) {
    resultsHero.classList.add("is-winner");
    setHeroIcon("ico-trophy");
    resultsRankBadge.textContent = `1ST OF ${totalPlayers}`;
    resultsTitle.textContent = "Victory";
    resultsSubtitle.textContent = `Final Score: ${me.score.toLocaleString()} · ${me.linesCleared} lines · ${me.rowsSent} rows sent`;
  } else if (me && myPlace >= 2) {
    resultsHero.classList.add(
      myPlace === 2 ? "is-second" : myPlace === 3 ? "is-third" : "is-loser",
    );
    setHeroIcon(myPlace <= 3 ? "ico-medal" : "ico-shield");
    resultsRankBadge.textContent = `RANK ${myPlace} OF ${totalPlayers}`;
    resultsTitle.textContent = `${formatOrdinal(myPlace)} Place`;
    resultsSubtitle.textContent = `Your Score: ${me.score.toLocaleString()} · Winner: ${state.winnerName || "—"}`;
  } else {
    resultsHero.classList.add("is-winner");
    setHeroIcon("ico-trophy");
    resultsRankBadge.textContent = "MATCH OVER";
    resultsTitle.textContent = state.winnerName ? `${state.winnerName} Wins!` : "Match Complete";
    resultsSubtitle.textContent = `${totalPlayers} players ranked`;
  }

  resultsPaTitle.textContent = isSoloRoom ? "Practice Again?" : "Play Again?";
  resultsPaPrefix.textContent = isSoloRoom ? "Choose within" : "Everyone must pick within";
  setBtnLabel(btnPaSame, "Play Again (Same)");
  setBtnLabel(btnPaRevote, isSoloRoom ? "Change Settings" : "Vote Again");
  setBtnLabel(btnPaNo, isSoloRoom ? "Back to Home" : "No (Lobby)");

  resultsBody.innerHTML = "";
  for (let idx = 0; idx < players.length; idx++) {
    const p = players[idx];
    const rank = p.placement || idx + 1;
    const isMe = p.sessionId === net.sessionId;
    const isWinnerRow = !isSolo && rank === 1;

    const tr = document.createElement("tr");
    if (isMe) tr.classList.add("is-me");
    if (isWinnerRow) tr.classList.add("is-winner-row");

    const tdRank = document.createElement("td");
    const rankPill = document.createElement("span");
    rankPill.className = `rank-pill rank-${Math.min(rank, 4)}`;
    rankPill.textContent = formatOrdinal(rank);
    tdRank.appendChild(rankPill);

    const tdName = document.createElement("td");
    const nameWrap = document.createElement("span");
    nameWrap.className = "results-player-cell";
    nameWrap.appendChild(makePlayerAvatar(p.name, p.colorIndex, true));
    nameWrap.appendChild(document.createTextNode(p.name));
    if (isMe && !isSolo) {
      const you = document.createElement("span");
      you.className = "badge-you";
      you.textContent = "(you)";
      nameWrap.appendChild(you);
    }
    if (p.isBot) {
      const bTag = document.createElement("span");
      bTag.className = "badge-bot";
      bTag.appendChild(makeIconSvg("ico-bot", "ico ico-xs"));
      bTag.appendChild(document.createTextNode("BOT"));
      nameWrap.appendChild(bTag);
    }
    if (isWinnerRow) {
      const wTag = document.createElement("span");
      wTag.className = "winner-tag";
      wTag.appendChild(makeIconSvg("ico-crown", "ico ico-xs"));
      wTag.appendChild(document.createTextNode("WINNER"));
      nameWrap.appendChild(wTag);
    }
    tdName.appendChild(nameWrap);

    const tdScore = document.createElement("td");
    tdScore.className = "num results-score";
    tdScore.textContent = p.score.toLocaleString();

    const tdLines = document.createElement("td");
    tdLines.className = "num";
    tdLines.textContent = String(p.linesCleared);

    const tdSent = document.createElement("td");
    tdSent.className = "num";
    tdSent.textContent = String(p.rowsSent);

    const tdTime = document.createElement("td");
    tdTime.className = "num";
    tdTime.textContent = formatDuration(p.survivalMs);

    tr.append(tdRank, tdName, tdScore, tdLines, tdSent, tdTime);
    resultsBody.appendChild(tr);
  }

  playAgainVotes.innerHTML = "";
  if (!isSoloRoom) {
    for (const p of players) {
      if (!p.connected || p.isBot) continue;
      const v = p.playAgainVote;
      const cls = v === "same" ? "same" : v === "revote" || v === "yes" ? "yes" : v === "no" ? "no" : "";
      const label =
        v === "same" ? "Same" : v === "revote" || v === "yes" ? "Vote Again" : v === "no" ? "No" : "...";
      const chip = document.createElement("span");
      chip.className = `pa-chip ${cls}`;
      chip.appendChild(document.createTextNode(`${p.name}: ${label}`));
      if (amHostInResults && p.sessionId !== net.sessionId) {
        const armed = armedKickSessionId === p.sessionId;
        const kickBtn = document.createElement("button");
        kickBtn.type = "button";
        kickBtn.className = `pa-kick-btn${armed ? " is-armed" : ""}`;
        kickBtn.title = armed ? `Click again to kick ${p.name}` : `Kick ${p.name} from room`;
        kickBtn.setAttribute(
          "aria-label",
          armed ? `Confirm kick ${p.name}` : `Kick ${p.name} from room`,
        );
        kickBtn.textContent = armed ? "Kick?" : "Kick";
        kickBtn.addEventListener("click", () => {
          triggerKickButton(p.sessionId, state);
          kickBtn.blur();
        });
        chip.appendChild(kickBtn);
      }
      playAgainVotes.appendChild(chip);
    }
  }
}

// Smooth timer refresh loop for Voting, Flow Pick, Chaos timer, Results, and Soundboard cooldowns
window.setInterval(() => {
  if (!currentState) return;
  const now = net.serverNow();
  if (currentState.phase === "voting") {
    syncVotingTimerUi(currentState);
  } else if (currentState.phase === "flow_pick") {
    syncFlowPickTimerUi(currentState);
    syncChaosTimerPill(currentState);
  } else if (currentState.phase === "countdown") {
    syncChaosTimerPill(currentState);
  } else if (currentState.phase === "results") {
    const rem = Math.max(0, currentState.phaseEndsAt - now);
    resultsTimer.textContent = `${Math.ceil(rem / 1000)}s`;
  } else if (currentState.phase === "playing") {
    syncChaosTimerPill(currentState);
    renderPowerUpHud(false);
    renderBottomKeybar();
    if (trayOpen) renderTouchTray();
  }
}, 200);

// UI Button handlers
btnCreate.addEventListener("click", async () => {
  audio.unlock();
  showHomeError("");
  btnCreate.disabled = true;
  btnSolo.disabled = true;
  try {
    await net.createRoom(getNickname(), attachNetworkHandlers(), selectedVideoId);
  } catch (err: unknown) {
    showHomeError(err instanceof Error ? err.message : "Could not create room. Is the server running?");
  } finally {
    btnCreate.disabled = false;
    btnSolo.disabled = false;
  }
});

btnSolo.addEventListener("click", async () => {
  audio.unlock();
  showHomeError("");
  btnCreate.disabled = true;
  btnSolo.disabled = true;
  try {
    await net.createSoloRoom(getNickname(), attachNetworkHandlers(), selectedVideoId);
  } catch (err: unknown) {
    showHomeError(err instanceof Error ? err.message : "Could not start solo practice. Is the server running?");
  } finally {
    btnCreate.disabled = false;
    btnSolo.disabled = false;
  }
});

btnJoin.addEventListener("click", async () => {
  audio.unlock();
  const code = normalizeRoomCode(inputRoomCode.value);
  if (!code) {
    showHomeError("Enter a room code to join.");
    return;
  }
  inputRoomCode.value = code;
  showHomeError("");
  btnJoin.disabled = true;
  try {
    await net.joinRoom(code, getNickname(), attachNetworkHandlers(), selectedVideoId);
  } catch (err: unknown) {
    showHomeError(formatJoinError(err, "Could not join room. Check the code and try again."));
  } finally {
    btnJoin.disabled = false;
  }
});

inputRoomCode.addEventListener("keydown", (e) => {
  if (e.key === "Enter") btnJoin.click();
});
inputNickname.addEventListener("keydown", (e) => {
  if (e.key === "Enter") btnCreate.click();
});

btnReady.addEventListener("click", () => {
  audio.unlock();
  const me = currentState?.players?.get(net.sessionId);
  net.sendReady(!me?.ready);
  btnReady.blur();
});

btnVoteStart.addEventListener("click", () => {
  audio.unlock();
  net.sendStartSoloNow();
  btnVoteStart.blur();
});

btnVoteKeepPrev.addEventListener("click", () => {
  audio.unlock();
  const me = currentState?.players?.get(net.sessionId);
  if (!me) return;
  hasInteractedInVoting = true;
  net.sendVote({
    mapId: (me.voteMap || undefined) as MapId | undefined,
    difficultyId: (me.voteDifficulty || undefined) as DifficultyId | undefined,
    attackMode: (me.voteAttackMode || undefined) as AttackMode | undefined,
    flowMode: (me.voteFlowMode || undefined) as FlowMode | undefined,
    powerUps: me.votePowerUps === "on" || me.votePowerUps === "off" ? me.votePowerUps : undefined,
  });
  if (currentState?.phase === "voting") {
    renderVoting(currentState);
  }
  btnVoteKeepPrev.blur();
});

btnLeave.addEventListener("click", () => void leaveCurrentRoom());
btnVoteLeave.addEventListener("click", () => void leaveCurrentRoom());
btnMatchLeave.addEventListener("click", () => void leaveCurrentRoom());

btnCopyCode.addEventListener("click", async () => {
  const code = currentState?.roomCode || net.roomCode;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(code);
    setBtnLabel(btnCopyCode, "Copied!");
    window.setTimeout(() => setBtnLabel(btnCopyCode, "Copy Code"), 1200);
  } catch {
    // ignore
  }
});

btnCopyLink.addEventListener("click", async () => {
  const code = currentState?.roomCode || net.roomCode;
  if (!code) return;
  try {
    await navigator.clipboard.writeText(getInviteUrl(code));
    setBtnLabel(btnCopyLink, "Copied!");
    window.setTimeout(() => setBtnLabel(btnCopyLink, "Copy Link"), 1200);
  } catch {
    // ignore
  }
});

btnPaSame.addEventListener("click", () => {
  audio.unlock();
  net.sendPlayAgain("same");
  btnPaSame.blur();
});

btnPaRevote.addEventListener("click", () => {
  audio.unlock();
  net.sendPlayAgain("revote");
  btnPaRevote.blur();
});

btnPaNo.addEventListener("click", () => {
  if (currentState?.isSoloRoom) {
    void leaveCurrentRoom();
    return;
  }
  net.sendPlayAgain("no");
  btnPaNo.blur();
});

btnReplayShowcase.addEventListener("click", () => {
  audio.unlock();
  videoShowcase.replayLastShowcase();
  btnReplayShowcase.blur();
});

btnClosedRejoin.addEventListener("click", async () => {
  audio.unlock();
  btnClosedRejoin.disabled = true;
  setBtnLabel(btnClosedRejoin, "Rejoining...");
  try {
    await net.retryJoinLastRoom(attachNetworkHandlers());
    overlayClosed.classList.add("hidden");
  } catch (err: unknown) {
    overlayClosedMsg.textContent = formatJoinError(
      err,
      "Could not rejoin room. It may have closed.",
    );
    setBtnLabel(btnClosedRejoin, "Try Rejoin Room");
    btnClosedRejoin.disabled = false;
  }
});

btnClosedHome.addEventListener("click", () => {
  overlayClosed.classList.add("hidden");
  showScreen("home");
});

// Seamlessly rejoin if user refreshed within the 30-second reconnect window
void net.tryAutoReconnect(attachNetworkHandlers());
