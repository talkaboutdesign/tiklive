import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import { make, parseGiftList, parseLivePage, parseProfilePage } from "./TikTokWeb.ts";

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
  it.effect("recognizes an explicit not-found response", () =>
    Effect.gen(function* () {
      const web = yield* make();
      expect(yield* Effect.result(web.getRoomStatus("someone"))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "UserNotFound" },
      });
    }).pipe(
      Effect.provideService(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ statusCode: 19881007 }))),
        ),
      ),
    ),
  );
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

const profilePage = (userInfo: unknown) =>
  `<html><script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">${JSON.stringify({
    __DEFAULT_SCOPE__: { "webapp.user-detail": userInfo === null ? null : { userInfo } },
  })}</script></html>`;

/** An HttpClient that answers by URL path and records every path it was asked for. */
const routes = (handlers: Record<string, () => Response>) => {
  const requested: Array<string> = [];
  const client = HttpClient.make((request, url) => {
    requested.push(url.pathname);
    const handler = handlers[url.pathname];
    return Effect.succeed(
      HttpClientResponse.fromWeb(request, handler ? handler() : new Response(null, { status: 500 })),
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

describe("parseProfilePage", () => {
  it("returns undefined when the page can't tell live from offline", () => {
    expect(parseProfilePage("<html>Please wait...</html>")).toBeUndefined();
    expect(parseProfilePage(profilePage(null))).toBeUndefined();
    expect(parseProfilePage(profilePage({}))).toBeUndefined();
    expect(parseProfilePage(profilePage({ user: { id: "42" } }))).toBeUndefined();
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

  for (const roomId of ["777", ""]) {
    it.effect(`falls back to the profile page for ${roomId ? "a live" : "an offline"} user`, () => {
      const http = routes({
        "/api-live/user/room/": () => new Response(null, { status: 403 }),
        "/@someone/live": () => new Response("<html>Please wait...</html>"),
        "/@someone": () =>
          new Response(profilePage({ user: { ...roomData.user, roomId }, stats: roomData.stats })),
      });
      return Effect.gen(function* () {
        const web = yield* make();
        expect(yield* web.getRoomStatus("someone")).toMatchObject({
          roomId,
          isLive: roomId !== "",
          owner: { nickname: "Some One", followerCount: 1200 },
        });
        expect(http.requested).toEqual(["/api-live/user/room/", "/@someone/live", "/@someone"]);
      }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
    });
  }

  it.effect("recognizes a profile page for an account that doesn't exist", () => {
    const http = routes({
      "/@someone": () =>
        new Response(
          '<script id="__UNIVERSAL_DATA_FOR_REHYDRATION__" type="application/json">{"__DEFAULT_SCOPE__":{"webapp.user-detail":{"statusCode":10221}}}</script>',
        ),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      expect(yield* Effect.result(web.getRoomStatus("someone"))).toMatchObject({
        _tag: "Failure",
        failure: { _tag: "UserNotFound" },
      });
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
            "Room lookup failed with HTTP 429. Live page had no room data (possibly a captcha or block page). Profile page failed with HTTP 500",
        },
      });
    }).pipe(Effect.provideService(HttpClient.HttpClient, http.client));
  });

  it.effect("does not consult the live page for an account that doesn't exist", () => {
    const http = routes({
      "/api-live/user/room/": () => Response.json({ statusCode: 19881007 }),
      "/@someone/live": () => new Response(livePage({ LiveRoom: { liveRoomUserInfo: roomData } })),
    });
    return Effect.gen(function* () {
      const web = yield* make();
      const result = yield* Effect.result(web.getRoomStatus("someone"));
      expect(result).toMatchObject({ _tag: "Failure", failure: { _tag: "UserNotFound" } });
      expect(http.requested).toEqual(["/api-live/user/room/"]);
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
