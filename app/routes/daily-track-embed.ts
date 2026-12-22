import type { Route } from "./+types/daily-track-embed";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { hiphopTracks } from "../db/schema";
import { getTake } from "../../workers/hiphop-takes";
import {
	audioMimeType,
	escapeHtml,
	isValidTrackDate,
	parseTakeId,
	takePagePath,
	trackAudioPath,
	trackPagePath,
} from "../daily-track/links";

/**
 * 埋め込み用の小さなプレーヤー /daily-track/:date/embed (?type=rap / ?take=テイクID)
 * X (Twitter) の player カードなど、iframe で埋め込むサービス向け。
 * サイト全体のレイアウト (ミニプレイヤー・PWA のインストール案内・Service Worker) を載せないよう、HTML を直接返す。
 */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { date } = params;
	if (!isValidTrackDate(date)) {
		return new Response("Not Found", { status: 404 });
	}
	const url = new URL(request.url);
	const type = url.searchParams.get("type") === "rap" ? "rap" : "instrumental";

	const takeParam = url.searchParams.get("take");
	const takeId = parseTakeId(takeParam);
	if (takeParam !== null && takeId === null) {
		return new Response("Not Found", { status: 404 });
	}

	const db = drizzle(context.cloudflare.env.DB);
	let track: { title: string | null; r2Key: string | null } | undefined;
	if (takeId !== null) {
		// 同じ日の別テイク (1 曲を指し続ける埋め込み)
		const take = await getTake(db, takeId);
		track = take && take.date === date && take.type === type ? take : undefined;
	} else {
		[track] = await db
			.select({
				title: hiphopTracks.title,
				r2Key: hiphopTracks.r2Key,
			})
			.from(hiphopTracks)
			.where(and(eq(hiphopTracks.date, date), eq(hiphopTracks.type, type)))
			.limit(1);
	}

	if (!track) {
		return new Response("Not Found", { status: 404 });
	}

	const title = escapeHtml(track.title || "Untitled Track");
	const pagePath = takeId !== null ? takePagePath(date, takeId) : trackPagePath(date);
	const pageUrl = escapeHtml(`${url.origin}${pagePath}`);
	const audioUrl = escapeHtml(trackAudioPath(date, type, takeId));
	const mimeType = audioMimeType(track.r2Key);

	const html = `<!DOCTYPE html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} - Daily Hiphop Track</title>
<style>
	html, body { margin: 0; height: 100%; }
	body {
		display: flex; flex-direction: column; justify-content: center; gap: 8px;
		box-sizing: border-box; padding: 12px 16px;
		background: linear-gradient(135deg, #2e1065, #4a044e 55%, #1e1b4b);
		color: #fff; font-family: system-ui, -apple-system, sans-serif;
	}
	.meta { display: flex; align-items: baseline; gap: 8px; min-width: 0; }
	.title { font-weight: 700; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; color: #fff; text-decoration: none; }
	.date { flex-shrink: 0; font-size: 11px; color: rgba(232, 121, 249, 0.85); }
	audio { width: 100%; height: 40px; }
</style>
</head>
<body>
	<div class="meta">
		<span class="date">${escapeHtml(date)}</span>
		<a class="title" href="${pageUrl}" target="_blank" rel="noopener">${title}</a>
	</div>
	<audio controls preload="none">
		<source src="${audioUrl}" type="${mimeType}">
	</audio>
</body>
</html>`;

	return new Response(html, {
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "public, max-age=300",
			// 他のサイトの iframe に入れてよいページ
			"Content-Security-Policy": "frame-ancestors *",
		},
	});
}
