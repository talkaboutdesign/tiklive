/**
 * Plain HTTPS calls to tiktok.com. None of these require request signing.
 */
import { type GiftInfo, normalizeUsername, type RoomOwner } from "@tiklive/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Cookies from "effect/http/Cookies";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import { TikTokRequestError, UserNotFound } from "./errors.ts";

export const DEFAULT_USER_AGENT =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/155.0.0.0 Safari/537.36";

export interface RoomStatus {
  readonly roomId: string;
  readonly isLive: boolean;
  readonly title: string;
  readonly viewerCount: number;
  readonly owner: RoomOwner;
  /** Unix ms when TikTok says the stream started. Only set when TikTok reports a start time. */
  readonly streamStartedAt?: number;
  /** Stream cover image URL. Only set when TikTok provides one. */
  readonly coverUrl?: string;
}

export interface TikTokWebOptions {
  readonly userAgent?: string;
}

export class TikTokWeb extends Context.Service<
  TikTokWeb,
  {
    readonly userAgent: string;
    /**
     * Anonymous `ttwid` device cookie the webcast WebSocket requires. TikTok
     * issues one on any plain page load. Cached; pass `refresh` to get a new one.
     */
    readonly getTtwid: (options?: {
      readonly refresh?: boolean;
    }) => Effect.Effect<string, TikTokRequestError>;
    /**
     * Looks up the user's current room and whether it's live. Uses the room API, and falls
     * back to the public `/@user/live` page, then the `/@user` profile page, when that fails or is
     * rate limited. The profile page has no title, viewer count or start time,
     * and rounds the follower count.
     */
    readonly getRoomStatus: (
      username: string,
    ) => Effect.Effect<RoomStatus, UserNotFound | TikTokRequestError>;
    /** The public gift catalog, sorted by price. Not cached here; callers cache. */
    readonly getGifts: () => Effect.Effect<ReadonlyArray<GiftInfo>, TikTokRequestError>;
  }
>()("@tiklive/core/TikTokWeb") {}

const requestError = (message: string, extra: { status?: number; rateLimited?: boolean } = {}) =>
  new TikTokRequestError({ message, ...extra });

export const make = (options: TikTokWebOptions = {}) =>
  Effect.gen(function* () {
    const client = yield* HttpClient.HttpClient;
    const userAgent = options.userAgent ?? DEFAULT_USER_AGENT;
    const cachedTtwid = yield* Ref.make(Option.none<string>());

    const headers = (extra: Record<string, string> = {}) => ({
      "User-Agent": userAgent,
      "Accept-Language": "en-US,en;q=0.9",
      Referer: "https://www.tiktok.com/",
      ...extra,
    });

    const fetchTtwid = client.get("https://www.tiktok.com/", { headers: headers() }).pipe(
      Effect.mapError((cause) => requestError(`Failed to load tiktok.com: ${cause.message}`)),
      Effect.flatMap((res) =>
        Option.match(Cookies.getValue(res.cookies, "ttwid"), {
          onNone: () =>
            Effect.fail(
              requestError(`TikTok did not issue a ttwid cookie (HTTP ${res.status})`, {
                status: res.status,
                rateLimited: res.status === 429,
              }),
            ),
          onSome: (ttwid) => Effect.succeed(ttwid),
        }),
      ),
      Effect.tap((ttwid) => Ref.set(cachedTtwid, Option.some(ttwid))),
    );

    const getTtwid = (opts: { readonly refresh?: boolean } = {}) =>
      Effect.flatMap(Ref.get(cachedTtwid), (cached) =>
        Option.isSome(cached) && !opts.refresh ? Effect.succeed(cached.value) : fetchTtwid,
      );

    /** The `api-live/user/room` JSON endpoint. Fast, but TikTok rate-limits it per IP. */
    const roomFromApi = (uniqueId: string) =>
      Effect.gen(function* () {
        const params = new URLSearchParams({
          aid: "1988",
          app_name: "tiktok_web",
          device_platform: "web_pc",
          uniqueId,
          sourceType: "54",
        });
        const res = yield* client
          .get(`https://www.tiktok.com/api-live/user/room/?${params}`, {
            headers: headers({ Accept: "application/json" }),
          })
          .pipe(Effect.mapError((cause) => requestError(`Room lookup failed: ${cause.message}`)));
        if (res.status < 200 || res.status >= 300) {
          return yield* requestError(`Room lookup failed with HTTP ${res.status}`, {
            status: res.status,
            rateLimited: res.status === 429,
          });
        }
        const text = yield* res.text.pipe(
          Effect.mapError((cause) => requestError(`Room lookup failed: ${cause.message}`)),
        );
        if (!text) {
          return yield* requestError("Room lookup returned an empty response (likely rate limited)", {
            status: res.status,
            rateLimited: true,
          });
        }
        const body = yield* Effect.try({
          try: () => JSON.parse(text) as RoomApiResponse,
          catch: () => requestError("Room lookup returned invalid JSON", { status: res.status }),
        });
        if (body?.statusCode === 19881007) {
          return yield* new UserNotFound({ username: uniqueId });
        }
        if (body?.statusCode) {
          return yield* requestError(`Room lookup failed: ${body.message ?? body.statusCode}`);
        }
        if (!body?.data?.user) {
          return yield* requestError("Room lookup returned no user data");
        }
        return toRoomStatus(body.data, uniqueId);
      });

    /** Loads a public tiktok.com page and maps the room data embedded in it. */
    const roomFromHtml = (
      label: string,
      path: string,
      uniqueId: string,
      parse: (html: string) => RoomData | "notFound" | undefined,
    ) =>
      Effect.gen(function* () {
        const res = yield* client
          .get(`https://www.tiktok.com/${path}`, { headers: headers({ Accept: "text/html" }) })
          .pipe(Effect.mapError((cause) => requestError(`${label} failed: ${cause.message}`)));
        if (res.status < 200 || res.status >= 300) {
          return yield* requestError(`${label} failed with HTTP ${res.status}`, {
            status: res.status,
            rateLimited: res.status === 429,
          });
        }
        const html = yield* res.text.pipe(
          Effect.mapError((cause) => requestError(`${label} failed: ${cause.message}`)),
        );
        const data = parse(html);
        if (data === "notFound") return yield* new UserNotFound({ username: uniqueId });
        if (!data?.user) {
          return yield* requestError(`${label} had no room data (possibly a captcha or block page)`, {
            status: res.status,
          });
        }
        return toRoomStatus(data, uniqueId);
      });

    const getRoomStatus = (username: string) => {
      const uniqueId = normalizeUsername(username);
      const profile = `@${encodeURIComponent(uniqueId)}`;
      return roomFromApi(uniqueId).pipe(
        Effect.catchTag("TikTokRequestError", (apiError) =>
          roomFromHtml("Live page", `${profile}/live`, uniqueId, parseLivePage).pipe(
            Effect.catchTag("TikTokRequestError", (liveError) =>
              roomFromHtml("Profile page", profile, uniqueId, parseProfilePage).pipe(
                // Keep the API's status: it is the primary source and usually the more telling one.
                Effect.catchTag("TikTokRequestError", (profileError) =>
                  Effect.fail(
                    new TikTokRequestError({
                      ...apiError,
                      message: `${apiError.message}. ${liveError.message}. ${profileError.message}`,
                    }),
                  ),
                ),
              ),
            ),
          ),
        ),
      );
    };

    const getGifts = () =>
      Effect.gen(function* () {
        const params = new URLSearchParams({
          aid: "1988",
          app_name: "tiktok_web",
          device_platform: "web_pc",
          browser_language: "en-US",
        });
        const res = yield* client
          .get(`https://webcast.tiktok.com/webcast/gift/list/?${params}`, {
            headers: headers({ Accept: "application/json" }),
          })
          .pipe(Effect.mapError((cause) => requestError(`Gift list failed: ${cause.message}`)));
        if (res.status < 200 || res.status >= 300) {
          return yield* requestError(`Gift list failed with HTTP ${res.status}`, {
            status: res.status,
            rateLimited: res.status === 429,
          });
        }
        const text = yield* res.text.pipe(
          Effect.mapError((cause) => requestError(`Gift list failed: ${cause.message}`)),
        );
        const body = yield* Effect.try({
          try: () => JSON.parse(text) as GiftApiResponse | null,
          catch: () => requestError("Gift list returned invalid JSON", { status: res.status }),
        });
        if (body?.status_code) {
          return yield* requestError(`Gift list failed: ${body.status_code}`);
        }
        return parseGiftList(body);
      });

    return TikTokWeb.of({ userAgent, getTtwid, getRoomStatus, getGifts });
  });

/** TikTokWeb backed by an `HttpClient` you provide (e.g. one routed through a proxy). */
export const layerWith = (
  options: TikTokWebOptions = {},
): Layer.Layer<TikTokWeb, never, HttpClient.HttpClient> => Layer.effect(TikTokWeb, make(options));

/** TikTokWeb using the runtime's global `fetch`. */
export const layer = (options: TikTokWebOptions = {}): Layer.Layer<TikTokWeb> =>
  layerWith(options).pipe(Layer.provide(FetchHttpClient.layer));

type RoomData = NonNullable<RoomApiResponse["data"]>;

function toRoomStatus(data: RoomData, uniqueId: string): RoomStatus {
  const { user, liveRoom, stats } = data;
  const startTime = liveRoom?.startTime ?? 0;
  const roomId = user?.roomId || liveRoom?.roomId || "";
  return {
    roomId,
    // liveRoom.status: 2 = live, 4 = ended.
    isLive: liveRoom?.status === 2 && !!roomId,
    title: liveRoom?.title ?? "",
    viewerCount: liveRoom?.liveRoomStats?.userCount ?? 0,
    owner: {
      userId: user?.id ?? "",
      uniqueId: user?.uniqueId ?? uniqueId,
      nickname: user?.nickname ?? "",
      profilePictureUrl: user?.avatarThumb ?? "",
      followerCount: stats?.followerCount ?? 0,
    },
    ...(startTime > 0 ? { streamStartedAt: startTime * 1000 } : {}),
    ...(liveRoom?.coverUrl ? { coverUrl: liveRoom.coverUrl } : {}),
  };
}

const SIGI_STATE = /<script[^>]*\bid="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/;

/**
 * Room data embedded in a `/@user/live` page (`SIGI_STATE.LiveRoom.liveRoomUserInfo`),
 * which has the same shape as the room API's `data`. Undefined when the page has none.
 */
export function parseLivePage(html: string): RoomData | undefined {
  const json = SIGI_STATE.exec(html)?.[1];
  if (!json) return undefined;
  try {
    const state = JSON.parse(json) as { LiveRoom?: { liveRoomUserInfo?: RoomData } } | null;
    const info = state?.LiveRoom?.liveRoomUserInfo;
    return info && typeof info === "object" ? info : undefined;
  } catch {
    return undefined;
  }
}

const UNIVERSAL_DATA = /<script[^>]*\bid="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

/**
 * Room data embedded in a `/@user` profile page. `user.roomId` is only set while the user is live,
 * and the page has no other details about the stream. Undefined when the page has no user, or no
 * `roomId` field to tell live from offline.
 */
export function parseProfilePage(html: string): RoomData | "notFound" | undefined {
  const json = UNIVERSAL_DATA.exec(html)?.[1];
  if (!json) return undefined;
  try {
    const state = JSON.parse(json) as ProfilePageState | null;
    const detail = state?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
    if (detail?.statusCode === 10221) return "notFound";
    const info = detail?.userInfo;
    const user = info?.user;
    if (typeof user?.roomId !== "string") return undefined;
    return {
      user,
      ...(info?.stats ? { stats: info.stats } : {}),
      liveRoom: { roomId: user.roomId, status: user.roomId ? 2 : 4 },
    };
  } catch {
    return undefined;
  }
}

/** Maps the gift catalog response to `GiftInfo`, skipping entries without an id or name. */
export const parseGiftList = (body: unknown): ReadonlyArray<GiftInfo> => {
  const gifts = (body as GiftApiResponse | null | undefined)?.data?.gifts;
  if (!Array.isArray(gifts)) return [];
  return gifts
    .flatMap((gift) => {
      if (typeof gift?.id !== "number" || typeof gift.name !== "string") return [];
      return [
        {
          giftId: gift.id,
          name: gift.name,
          diamondCount: gift.diamond_count ?? 0,
          imageUrl: gift.image?.url_list?.[0] ?? "",
          // Type 1 gifts are streakable (repeated sends combine until the streak ends).
          streakable: gift.type === 1,
        },
      ];
    })
    .sort((a, b) => a.diamondCount - b.diamondCount || a.name.localeCompare(b.name));
};

interface ProfilePageState {
  __DEFAULT_SCOPE__?: {
    "webapp.user-detail"?: {
      statusCode?: number;
      userInfo?: Pick<RoomData, "user" | "stats">;
    } | null;
  };
}

interface GiftApiResponse {
  status_code?: number;
  data?: {
    gifts?: Array<{
      id?: number;
      name?: string;
      diamond_count?: number;
      type?: number;
      image?: { url_list?: Array<string> };
    } | null>;
  };
}

interface RoomApiResponse {
  statusCode?: number;
  message?: string;
  data?: {
    user?: {
      id?: string;
      uniqueId?: string;
      nickname?: string;
      avatarThumb?: string;
      roomId?: string;
      status?: number;
    };
    stats?: { followerCount?: number };
    liveRoom?: {
      roomId?: string;
      status?: number;
      title?: string;
      liveRoomStats?: { userCount?: number };
      /** Unix seconds. */
      startTime?: number;
      coverUrl?: string;
    };
  };
}
