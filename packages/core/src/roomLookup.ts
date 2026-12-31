import { normalizeUsername, type RoomOwner } from "@tiklive/contracts";
import * as Effect from "effect/Effect";
import type * as HttpClient from "effect/http/HttpClient";
import { TikTokRequestError, UserNotFound } from "./errors.ts";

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

/** Webcast IDs travel as decimal strings in JSON and positive int64s in the join frame. */
export function isRoomId(value: unknown): value is string {
  return (
    typeof value === "string" && /^[1-9]\d{0,18}$/.test(value) && BigInt(value) <= 0x7fff_ffff_ffff_ffffn
  );
}

interface RoomData {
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
}

interface RoomApiResponse {
  statusCode?: number;
  message?: string;
  data?: RoomData;
}

interface ProfilePageState {
  __DEFAULT_SCOPE__?: {
    "webapp.user-detail"?: {
      statusCode?: number;
      userInfo?: Pick<RoomData, "user"> & { statsV2?: { followerCount?: string } };
    } | null;
  };
}

interface RoomInfoResponse {
  status_code?: number;
  data?: {
    id_str?: string;
    status?: number;
    title?: string;
    user_count?: number;
    create_time?: number;
    cover?: { url_list?: string[] };
    owner?: { id_str?: string; display_id?: string; follow_info?: { follower_count?: number } };
  };
}

const SIGI_STATE = /<script[^>]*\bid="SIGI_STATE"[^>]*>([\s\S]*?)<\/script>/;
const UNIVERSAL_DATA = /<script[^>]*\bid="__UNIVERSAL_DATA_FOR_REHYDRATION__"[^>]*>([\s\S]*?)<\/script>/;

function embeddedJson<T>(html: string, pattern: RegExp): T | undefined {
  const json = pattern.exec(html)?.[1];
  if (!json) return undefined;
  try {
    return JSON.parse(json) as T;
  } catch {
    return undefined;
  }
}

/** The public LIVE page embeds the same room data as the room API. */
export function parseLivePage(html: string): RoomData | undefined {
  const state = embeddedJson<{ LiveRoom?: { liveRoomUserInfo?: RoomData } }>(html, SIGI_STATE);
  const info = state?.LiveRoom?.liveRoomUserInfo;
  return info && typeof info === "object" ? info : undefined;
}

function parseProfilePage(html: string): RoomData | "notFound" | undefined {
  const state = embeddedJson<ProfilePageState>(html, UNIVERSAL_DATA);
  const detail = state?.__DEFAULT_SCOPE__?.["webapp.user-detail"];
  if (detail?.statusCode === 10221 && !detail.userInfo?.user) return "notFound";
  const info = detail?.userInfo;
  if (detail?.statusCode || !info?.user) return undefined;
  // Only statsV2 has the exact count. A rounded value can overwrite a better one on reconnect.
  const count = info.statsV2?.followerCount;
  const data: RoomData = { user: info.user };
  if (typeof count === "string" && /^\d+$/.test(count) && Number.isSafeInteger(Number(count))) {
    data.stats = { followerCount: Number(count) };
  }
  return data;
}

function matchesUsername(actual: unknown, expected: string) {
  return actual === undefined || (typeof actual === "string" && actual.toLowerCase() === expected);
}

function toRoomStatus(data: RoomData, uniqueId: string, roomId: string): RoomStatus | undefined {
  const { user, liveRoom, stats } = data;
  // A live account can have an empty profile roomId, and an ended room can still have an ID.
  if (liveRoom?.status !== 4 && liveRoom?.status !== 2) return undefined;
  if (liveRoom.status === 2 && !roomId) return undefined;
  const startTime = liveRoom.startTime ?? 0;
  return {
    roomId,
    isLive: liveRoom.status === 2,
    title: liveRoom.title ?? "",
    viewerCount: liveRoom.liveRoomStats?.userCount ?? 0,
    owner: {
      userId: user?.id ?? "",
      uniqueId: user?.uniqueId ?? uniqueId,
      nickname: user?.nickname ?? "",
      profilePictureUrl: user?.avatarThumb ?? "",
      followerCount: stats?.followerCount ?? 0,
    },
    ...(startTime > 0 ? { streamStartedAt: startTime * 1000 } : {}),
    ...(liveRoom.coverUrl ? { coverUrl: liveRoom.coverUrl } : {}),
  };
}

export const makeRoomLookup = (client: HttpClient.HttpClient, headers: Record<string, string>) => {
  const read = (label: string, url: string, accept: string) =>
    Effect.gen(function* () {
      const failed = (cause: { message: string }) =>
        new TikTokRequestError({ message: `${label} failed: ${cause.message}` });
      const res = yield* client
        .get(url, { headers: { ...headers, Accept: accept } })
        .pipe(Effect.mapError(failed));
      const status = res.status;
      if (status < 200 || status >= 300) {
        return yield* new TikTokRequestError({
          message: `${label} failed with HTTP ${status}`,
          status,
          rateLimited: status === 429,
        });
      }
      const text = yield* res.text.pipe(Effect.mapError(failed));
      if (!text) {
        return yield* new TikTokRequestError({
          message: `${label} returned an empty response (likely rate limited)`,
          status,
          rateLimited: true,
        });
      }
      return { text, status };
    });

  const json = <A>(label: string, url: string) =>
    read(label, url, "application/json").pipe(
      Effect.flatMap(({ text, status }) =>
        Effect.try({
          try: () => JSON.parse(text) as A | null,
          catch: () => new TikTokRequestError({ message: `${label} returned invalid JSON`, status }),
        }),
      ),
    );

  const page = (label: string, url: string, parse: (html: string) => RoomData | "notFound" | undefined) =>
    [label, read(label, url, "text/html").pipe(Effect.map(({ text }) => parse(text)))] as const;

  const roomFromApi = (uniqueId: string) =>
    Effect.gen(function* () {
      const params = new URLSearchParams({
        aid: "1988",
        app_name: "tiktok_web",
        device_platform: "web_pc",
        uniqueId,
        sourceType: "54",
      });
      const body = yield* json<RoomApiResponse>(
        "Room lookup",
        `https://www.tiktok.com/api-live/user/room/?${params}`,
      );
      if (body?.statusCode === 19881007) return "notFound" as const;
      if (body?.statusCode) {
        return yield* new TikTokRequestError({
          message: `Room lookup failed: ${body.message ?? body.statusCode}`,
        });
      }
      return body?.data;
    });

  /** Only needed when we have a candidate ID but no definitive live/ended status. */
  const verify = (roomId: string, data: RoomData, uniqueId: string) =>
    Effect.gen(function* () {
      const body = yield* json<RoomInfoResponse>(
        "Room info",
        `https://webcast.tiktok.com/webcast/room/info/?aid=1988&room_id=${roomId}`,
      );
      const room = body?.data;
      if (body?.status_code) {
        return yield* new TikTokRequestError({ message: `Room info failed: ${body.status_code}` });
      }
      const owner = room?.owner;
      if (
        room?.id_str !== roomId ||
        !matchesUsername(owner?.display_id, uniqueId) ||
        (data.user?.id && owner?.id_str && owner.id_str !== data.user.id)
      ) {
        return yield* new TikTokRequestError({
          message: "Room info did not match the requested room or owner",
        });
      }
      const status = toRoomStatus(
        {
          ...data,
          stats: { followerCount: owner?.follow_info?.follower_count ?? data.stats?.followerCount ?? 0 },
          liveRoom: {
            status: room.status ?? 0,
            title: room.title ?? "",
            startTime: room.create_time ?? 0,
            coverUrl: room.cover?.url_list?.[0] ?? "",
            liveRoomStats: { userCount: room.user_count ?? 0 },
          },
        },
        uniqueId,
        roomId,
      );
      if (!status)
        return yield* new TikTokRequestError({ message: "Room info had no recognized live status" });
      return status;
    });

  return (username: string) =>
    Effect.gen(function* () {
      const uniqueId = normalizeUsername(username);
      const url = `https://www.tiktok.com/@${encodeURIComponent(uniqueId)}`;
      const sources = [
        ["Room lookup", roomFromApi(uniqueId)],
        page("Live page", `${url}/live`, parseLivePage),
        page("Profile page", url, parseProfilePage),
      ] as const;

      const errors: TikTokRequestError[] = [];
      let missing = 0;
      let foundUser = false;
      let candidate: { roomId: string; data: RoomData } | undefined;
      for (const [label, lookup] of sources) {
        const result = yield* Effect.result(lookup);
        if (result._tag === "Failure") {
          errors.push(result.failure);
          continue;
        }
        const data = result.success;
        if (data === "notFound") {
          // The room API can return user_not_found for an existing account.
          missing++;
          errors.push(new TikTokRequestError({ message: `${label} reported user not found` }));
          continue;
        }
        if (!data?.user || typeof data.user !== "object") {
          errors.push(new TikTokRequestError({ message: `${label} had no room data` }));
          continue;
        }
        if (!matchesUsername(data.user.uniqueId, uniqueId)) {
          errors.push(new TikTokRequestError({ message: `${label} returned a different user` }));
          continue;
        }
        foundUser ||= data.user.uniqueId !== undefined;
        const roomId = data.user.roomId || data.liveRoom?.roomId || "";
        if (data.liveRoom?.roomId && data.liveRoom.roomId !== roomId) {
          errors.push(new TikTokRequestError({ message: `${label} returned conflicting room IDs` }));
          continue;
        }
        if (roomId !== "" && !isRoomId(roomId)) {
          errors.push(new TikTokRequestError({ message: `${label} returned an invalid room ID` }));
          continue;
        }
        const status = toRoomStatus(data, uniqueId, roomId);
        if (status) return status;
        if (roomId) candidate = { roomId, data };
        errors.push(
          new TikTokRequestError({
            message: roomId ? `${label} had no recognized live status` : `${label} had no room ID`,
          }),
        );
      }

      if (candidate) {
        const result = yield* Effect.result(verify(candidate.roomId, candidate.data, uniqueId));
        if (result._tag === "Success") return result.success;
        errors.push(result.failure);
      } else if (missing === 2 && !foundUser) {
        return yield* new UserNotFound({ username: uniqueId });
      }
      // Preserve the primary API's HTTP status and rate-limit flag.
      return yield* new TikTokRequestError({
        ...errors[0],
        message: errors.map((error) => error.message).join(". "),
      });
    });
};
