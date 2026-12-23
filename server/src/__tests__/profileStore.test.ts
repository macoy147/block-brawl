import { describe, expect, it } from "vitest";
import {
  PlayerProfileStore,
  isPrivateOrLoopbackIp,
  parseCookies,
} from "../profileStore.js";

describe("PlayerProfileStore", () => {
  it("saves and merges profile fields by clientKey without erasing existing nickname", () => {
    const store = new PlayerProfileStore();
    store.save({ clientKey: "ck-1", nickname: "Macoy", videoId: "video:abc" });
    store.save({ clientKey: "ck-1", themeId: "pop-ink" });
    store.save({ clientKey: "ck-1", nickname: "   " });

    const profile = store.get("ck-1");
    expect(profile?.nickname).toBe("Macoy");
    expect(profile?.videoId).toBe("video:abc");
    expect(profile?.themeId).toBe("pop-ink");
  });

  it("falls back to private/LAN IP when clientKey is missing, never on public IPs", () => {
    const store = new PlayerProfileStore();
    store.save({ clientKey: "ck-lan", ip: "::ffff:192.168.1.25", nickname: "LanFriend" });
    store.save({ clientKey: "ck-pub", ip: "203.0.113.10", nickname: "PublicUser" });

    expect(isPrivateOrLoopbackIp("127.0.0.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("::1")).toBe(true);
    expect(isPrivateOrLoopbackIp("::ffff:192.168.1.25")).toBe(true);
    expect(isPrivateOrLoopbackIp("172.24.48.1")).toBe(true);
    expect(isPrivateOrLoopbackIp("10.0.31.94")).toBe(true);
    expect(isPrivateOrLoopbackIp("203.0.113.10")).toBe(false);

    expect(store.get("", "192.168.1.25")?.nickname).toBe("LanFriend");
    expect(store.get("", "203.0.113.10")).toBeNull();
    expect(store.get("ck-pub", "203.0.113.10")?.nickname).toBe("PublicUser");
  });

  it("parses cookie headers safely", () => {
    const cookies = parseCookies("foo=bar; bb_client_key=abc%2D123; empty=");
    expect(cookies.foo).toBe("bar");
    expect(cookies.bb_client_key).toBe("abc-123");
    expect(cookies.empty).toBe("");
    expect(parseCookies(undefined)).toEqual({});
  });
});
