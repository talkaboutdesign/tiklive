import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { make, parseGiftList, parseLivePage } from "./TikTokWeb.ts";

describe("parseGiftList", () => {
  it("maps catalog entries to GiftInfo, skipping entries without an id or name", () => {
    const gifts = parseGiftList({
      status_code: 0,
      data: {
        gifts: [
          {
            id: 5655,
            name: "Rose",
            diamond_count: 1,
            type: 1,
            image: { url_list: ["https://img.example/rose.webp"] },
          },
          { name: "No id", diamond_count: 5, type: 0 },
          { id: 1, diamond_count: 5, type: 0 },
          { id: 2, name: "Lion", diamond_count: 29999, type: 0 },
        ],
      },
    });

    expect(gifts).toEqual([
      {
        giftId: 5655,
        name: "Rose",
        diamondCount: 1,
        imageUrl: "https://img.example/rose.webp",
        streakable: true,
      },
      { giftId: 2, name: "Lion", diamondCount: 29999, imageUrl: "", streakable: false },
    ]);
  });

  it("sorts by price, then name", () => {
    const gifts = parseGiftList({
      data: {
        gifts: [
          { id: 3, name: "Zeta", diamond_count: 5 },
          { id: 4, name: "Alpha", diamond_count: 5 },
          { id: 5, name: "Cheap", diamond_count: 1 },
        ],
      },
    });
    expect(gifts.map((g) => g.name)).toEqual(["Cheap", "Alpha", "Zeta"]);
  });

  it("returns an empty list for unexpected shapes", () => {
    expect(parseGiftList(null)).toEqual([]);
    expect(parseGiftList({})).toEqual([]);
    expect(parseGiftList({ data: { gifts: "nope" } })).toEqual([]);
  });
});

describe("room lookup failures", () => {
  for (const body of [{ statusCode: 12345, message: "temporary failure" }, {}, null]) {
    it.effect(`keeps unexpected response ${JSON.stringify(body)} retryable`, () =>
      Effect.gen(function* () {
        const web = yield* make();
        const result = yield* Effect.result(web.getRoomStatus("someone"));
        expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "TikTokRequestError" } });
      }).pipe(
        Effect.provideService(
          HttpClient.HttpClient,
          HttpClient.make((request) =>
            Effect.succeed(HttpClientResponse.fromWeb(request, Response.json(body))),
          ),
        ),
      ),
    );
  }
});

const roomData = {
  user: {
    id: "42",
    uniqueId: "someone",
    nickname: "Some One",
    avatarThumb: "https://img/a.webp",
    roomId: "777",
  },
  stats: { followerCount: 1200 },
  liveRoom: { status: 2, title: "Hello", startTime: 1791744000, liveRoomStats: { userCount: 15 } },
};

const livePage = (state: unknown) =>
  `<html><head><script id="SIGI_STATE" type="application/json">${JSON.stringify(state)}</script></head></html>`;

const profilePage = (userInfo: unknown, statusCode = 0) =>
  `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { "webapp.user-detail": { statusCode, userInfo } },
  })}</script></html>`;

/** An HttpClient that answers by URL path and records every path it was asked for. */
const routes = (handlers: Record<string, (url: URL) => Response>) => {
  const requested: Array<string> = [];
  const client = HttpClient.make((request, url) => {
    requested.push(url.pathname);
    const handler = handlers[url.pathname];
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, handler ? handler(url) : new Response(null, { status: 500 })),
    );
  });
  return { client, requested };
};

describe("parseLivePage", () => {
  it("reads the room data embedded in a live page", () => {
    expect(parseLivePage(livePage({ LiveRoom: { liveRoomUserInfo: roomData } }))).toEqual(roomData);
  });

  it("returns undefined for pages without room data", () => {
    expect(parseLivePage("<html>captcha</html>")).toBeUndefined();
    expect(parseLivePage(livePage({ LiveRoom: {} }))).toBeUndefined();
    expect(parseLivePage(livePage(null))).toBeUndefined();
    expect(
      parseLivePage('<script id="SIGI_STATE" type="application/json">{not json</script>'),
    ).toBeUndefined();
  });
});

describe("room lookup", () => {
  it.effect("maps the room API response", () => {
    const http = routes({
      "/api-live/user/room/": () => Response.json({ statusCode: 0, data: roomData }),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      const room = yield* web.getRoomStatus("@Someone");
      expect(room).toEqual({
        roomId: "777",
        isLive: true,
        title: "Hello",
        viewerCount: 15,
        owner: {
          userId: "42",
          uniqueId: "someone",
          nickname: "Some One",
          profilePictureUrl: "https://img/a.webp",
          followerCount: 1200,
        },
        streamStartedAt: 1791744000000,
      });
      expect(http.requested).toEqual(["/api-live/user/room/"]);
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });

  it.effect("falls back to the live page when the API is rate limited", () => {
    const http = routes({
      "/api-live/user/room/": () => new Response("", { status: 200 }),
      "/@someone/live": () => new Response(livePage({ LiveRoom: { liveRoomUserInfo: roomData } })),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      const room = yield* web.getRoomStatus("someone");
      expect(room).toMatchObject({ roomId: "777", isLive: true, owner: { uniqueId: "someone" } });
      expect(http.requested).toEqual(["/api-live/user/room/", "/@someone/live"]);
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });

  it.effect("says what each source answered when all of them fail", () => {
    const http = routes({
      "/api-live/user/room/": () => new Response(null, { status: 429 }),
      "/@someone/live": () => new Response("<html>captcha</html>"),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      const result = yield* Effect.result(web.getRoomStatus("someone"));
      expect(result).toMatchObject({
        _tag: "Failure",
        failure: {
          _tag: "TikTokRequestError",
          status: 429,
          rateLimited: true,
          message:
            "Room lookup failed with HTTP 429. Live page had no room data. Profile page failed with HTTP 500",
        },
      });
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });

  it.effect("checks the LIVE page when the API incorrectly reports user_not_found", () => {
    const http = routes({
      "/api-live/user/room/": () => Response.json({ statusCode: 19881007 }),
      "/@someone/live": () => new Response(livePage({ LiveRoom: { liveRoomUserInfo: roomData } })),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      expect(yield* web.getRoomStatus("someone")).toMatchObject({ roomId: "777", isLive: true });
      expect(http.requested).toEqual(["/api-live/user/room/", "/@someone/live"]);
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });

  it.effect("uses the live room's id when the user record has none", () => {
    const http = routes({
      "/api-live/user/room/": () =>
        Response.json({
          data: {
            ...roomData,
            user: { ...roomData.user, roomId: "" },
            liveRoom: { ...roomData.liveRoom, roomId: "888" },
          },
        }),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      expect(yield* web.getRoomStatus("someone")).toMatchObject({ roomId: "888", isLive: true });
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });
});

const roomInfo = {
  id_str: "777",
  status: 2,
  title: "Hello",
  user_count: 15,
  create_time: 1791744000,
  cover: { url_list: ["https://img/cover.webp"] },
  owner: { id_str: "42", display_id: "someone", follow_info: { follower_count: 1234 } },
};

const blocked = {
  "/api-live/user/room/": () => new Response(null, { status: 403 }),
  "/@someone/live": () => new Response("<html>Please wait...</html>"),
};
const profile = () => new Response(profilePage({ user: roomData.user, stats: roomData.stats }));
const lookup = (http: ReturnType<typeof routes>) =>
  Effect.flatMap(make(), (web) => web.getRoomStatus("@Someone")).pipe(
    Effect.provideService(HttpClient.HttpClient, http.client),
  );

describe("room lookup with incomplete data", () => {
  it.effect("honors an explicit ended status without requesting more pages", () => {
    const http = routes({
      "/api-live/user/room/": () => Response.json({ data: { ...roomData, liveRoom: { status: 4 } } }),
    });
    return Effect.gen(function* () {
      expect(yield* lookup(http)).toMatchObject({ isLive: false, roomId: "777" });
      expect(http.requested).toEqual(["/api-live/user/room/"]);
    });
  });

  it.effect("keeps the original HTTP status for malformed API responses", () => {
    const http = routes({ "/api-live/user/room/": () => new Response("<html>blocked</html>") });
    return Effect.gen(function* () {
      expect(yield* Effect.flip(lookup(http))).toMatchObject({
        _tag: "TikTokRequestError",
        status: 200,
        message: expect.stringContaining("invalid JSON"),
      });
    });
  });

  it.effect("verifies a profile room ID without signing and restores room metadata", () => {
    const http = routes({
      ...blocked,
      "/@someone": profile,
      "/webcast/room/info/": (url) => {
        expect(url.href).toBe("https://webcast.tiktok.com/webcast/room/info/?aid=1988&room_id=777");
        return Response.json({ status_code: 0, data: roomInfo });
      },
    });
    return Effect.gen(function* () {
      expect(yield* lookup(http)).toMatchObject({
        roomId: "777",
        isLive: true,
        title: "Hello",
        viewerCount: 15,
        streamStartedAt: 1791744000000,
        coverUrl: "https://img/cover.webp",
        owner: { nickname: "Some One", followerCount: 1234 },
      });
      expect(http.requested).toEqual([
        "/api-live/user/room/",
        "/@someone/live",
        "/@someone",
        "/webcast/room/info/",
      ]);
    });
  });

  it.effect("honors an ended status even if the profile still lists a room", () => {
    const http = routes({
      ...blocked,
      "/@someone": profile,
      "/webcast/room/info/": () => Response.json({ data: { id_str: "777", status: 4 } }),
    });
    return Effect.gen(function* () {
      expect(yield* lookup(http)).toMatchObject({ roomId: "777", isLive: false });
    });
  });

  it.effect("uses the exact profile follower count when room info omits it", () => {
    const http = routes({
      ...blocked,
      "/@someone": () => new Response(profilePage({ ...roomData, statsV2: { followerCount: "1239" } })),
      "/webcast/room/info/": () => Response.json({ data: { id_str: "777", status: 2 } }),
    });
    return Effect.gen(function* () {
      expect(yield* lookup(http)).toMatchObject({ owner: { followerCount: 1239 } });
    });
  });

  it.effect("keeps an ID from a partial LIVE page when the profile has none", () => {
    const http = routes({
      ...blocked,
      "/@someone/live": () =>
        new Response(livePage({ LiveRoom: { liveRoomUserInfo: { user: roomData.user } } })),
      "/@someone": () => new Response(profilePage({ user: { ...roomData.user, roomId: "" } })),
      "/webcast/room/info/": () => Response.json({ data: roomInfo }),
    });
    return Effect.gen(function* () {
      expect(yield* lookup(http)).toMatchObject({ isLive: true, roomId: "777" });
      expect(http.requested.at(-1)).toBe("/webcast/room/info/");
    });
  });

  it.effect("tries the next source for missing status, missing live ID and mismatched users", () =>
    Effect.gen(function* () {
      for (const data of [
        { user: roomData.user },
        { ...roomData, user: { id: "42" } },
        { ...roomData, user: { ...roomData.user, roomId: "0" } },
        { ...roomData, user: { ...roomData.user, uniqueId: "elsewhere" } },
        { ...roomData, liveRoom: { status: 2, roomId: "888" } },
      ]) {
        const http = routes({
          "/api-live/user/room/": () => Response.json({ data }),
          "/@someone/live": () => new Response(livePage({ LiveRoom: { liveRoomUserInfo: roomData } })),
        });
        expect(yield* lookup(http)).toMatchObject({ isLive: true, roomId: "777" });
        expect(http.requested).toEqual(["/api-live/user/room/", "/@someone/live"]);
      }
    }),
  );

  it.effect("does not treat an empty profile ID, a block page or bad IDs as offline", () =>
    Effect.gen(function* () {
      for (const html of [
        "<html>Please wait...</html>",
        profilePage(null),
        profilePage({ user: roomData.user }, 12345),
        profilePage({ user: { ...roomData.user, uniqueId: "other" } }),
        ...[undefined, "", "0", "-1", "not-a-number", "9223372036854775808", 777].map((roomId) =>
          profilePage({ user: { ...roomData.user, roomId } }),
        ),
      ]) {
        const http = routes({ ...blocked, "/@someone": () => new Response(html) });
        expect(yield* Effect.flip(lookup(http))).toMatchObject({ _tag: "TikTokRequestError", status: 403 });
        expect(http.requested).toHaveLength(3);
      }
    }),
  );

  it.effect("keeps ambiguous and mismatched room info retryable with the original API error", () =>
    Effect.gen(function* () {
      for (const body of [
        { status_code: 10011, data: { prompts: "" } },
        { data: { id_str: "777" } },
        { data: { ...roomInfo, status: 0 } },
        { data: { ...roomInfo, id_str: "888" } },
        { data: { ...roomInfo, owner: { display_id: "other" } } },
        { data: { ...roomInfo, owner: { id_str: "43" } } },
      ]) {
        const http = routes({
          ...blocked,
          "/@someone": profile,
          "/webcast/room/info/": () => Response.json(body),
        });
        expect(yield* Effect.flip(lookup(http))).toMatchObject({
          _tag: "TikTokRequestError",
          status: 403,
          rateLimited: false,
          message: expect.stringContaining("Room info"),
        });
      }
    }),
  );

  it.effect("requires both the API and the profile to confirm a missing account", () =>
    Effect.gen(function* () {
      for (const [apiMissing, profileMissing] of [
        [true, true],
        [true, false],
        [false, true],
      ]) {
        const http = routes({
          ...blocked,
          "/api-live/user/room/": () =>
            apiMissing ? Response.json({ statusCode: 19881007 }) : new Response(null, { status: 403 }),
          "/@someone": () =>
            new Response(
              profileMissing
                ? profilePage(null, 10221)
                : profilePage({ user: { ...roomData.user, roomId: "" } }),
            ),
        });
        expect((yield* Effect.flip(lookup(http)))._tag).toBe(
          apiMissing && profileMissing ? "UserNotFound" : "TikTokRequestError",
        );
      }
    }),
  );

  it.effect("keeps polling if the LIVE page identifies the user despite two missing account errors", () => {
    const http = routes({
      "/api-live/user/room/": () => Response.json({ statusCode: 19881007 }),
      "/@someone/live": () =>
        new Response(livePage({ LiveRoom: { liveRoomUserInfo: { user: { uniqueId: "Someone" } } } })),
      "/@someone": () => new Response(profilePage(null, 10221)),
    });
    return Effect.gen(function* () {
      expect((yield* Effect.flip(lookup(http)))._tag).toBe("TikTokRequestError");
    });
  });
});
