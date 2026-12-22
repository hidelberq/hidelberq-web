import type { Route } from "./+types/daily-track-audio";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { hiphopTracks } from "../db/schema";
import { getTake } from "../../workers/hiphop-takes";

/**
 * 日替わりHiphopトラックの音声ファイルを配信するloader
 * /daily-track/audio/:date/:type (type: "instrumental" | "rap")
 * /daily-track/audio/:date/instrumental?take=ID で、使っていないテイクも聴ける
 */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { date, type } = params;

	if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
		return new Response("Invalid date format", { status: 400 });
	}

	if (type !== "instrumental" && type !== "rap") {
		return new Response("Invalid type. Use 'instrumental' or 'rap'", {
			status: 400,
		});
	}

	const db = drizzle(context.cloudflare.env.DB);
	const url = new URL(request.url);
	const bucket = context.cloudflare.env.MUSIC_BUCKET;

	let object: R2ObjectBody | null = null;
	let ext = "mp3";
	let contentType = "audio/mpeg";
	// ?take=ID のテイクは中身が変わらないので長くキャッシュする。
	// 日付だけの URL は「その日に使う曲」で、切り替えられるので短めにする
	let cacheControl = "public, max-age=300";

	const takeParam = url.searchParams.get("take");
	if (takeParam) {
		const take = await getTake(db, Number(takeParam));
		if (!take || take.date !== date || take.type !== type) {
			return new Response("Take not found", { status: 404 });
		}
		object = await bucket.get(take.r2Key);
		cacheControl = "public, max-age=31536000, immutable";
	} else {
		// その日に使う曲の R2 キーを DB から引く (テイク機能より前の曲は決まった名前のキー)
		const [active] = await db
			.select({ r2Key: hiphopTracks.r2Key })
			.from(hiphopTracks)
			.where(and(eq(hiphopTracks.date, date), eq(hiphopTracks.type, type)))
			.limit(1);
		if (active?.r2Key) {
			object = await bucket.get(active.r2Key);
			if (active.r2Key.endsWith(".m4a")) {
				ext = "m4a";
				contentType = "audio/mp4";
			}
		}
		// mp3を優先し、なければm4aを探す
		if (!object) {
			object = await bucket.get(`hiphop/${date}/${type}.mp3`);
			ext = "mp3";
			contentType = "audio/mpeg";
		}
		if (!object) {
			object = await bucket.get(`hiphop/${date}/${type}.m4a`);
			ext = "m4a";
			contentType = "audio/mp4";
		}
	}

	if (!object) {
		return new Response("Track not found", { status: 404 });
	}

	const isDownload = url.searchParams.get("download") === "1";

	const headers: Record<string, string> = {
		"Content-Type": contentType,
		"Cache-Control": cacheControl,
		ETag: object.httpEtag,
	};

	if (isDownload) {
		const downloadFilename = takeParam
			? `${date}-${type}-take${takeParam}.${ext}`
			: `${date}-${type}.${ext}`;
		headers["Content-Disposition"] =
			`attachment; filename="${downloadFilename}"`;
	}

	return new Response(object.body, { headers });
}
