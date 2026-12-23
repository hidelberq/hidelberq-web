import { drizzle } from "drizzle-orm/d1";
import { asc, desc, eq, gt, lt } from "drizzle-orm";
import { data } from "react-router";
import { hiphopTrackTakes, hiphopTracks } from "../db/schema";
import { audioMimeType, isValidTrackDate, sharePagePath, trackPagePath } from "./links";
import type { PublicTrack } from "./track-card";

/**
 * 曲の詳細ページ (/daily-track/:date と /daily-track/:date/take/:takeId) の loader で使うデータ。
 * 公開ページなので、日記の中身 (diaryContent) やプロンプトは読み出さない。
 *
 * - /daily-track/:date はその日に使っている曲 (hiphop_tracks)。/debug で切り替えると中身が変わる
 * - /daily-track/:date/take/:takeId はテイク (hiphop_track_takes) 1 曲。同じ日に何曲あっても 1 曲を指し続ける
 */
export async function loadTrackDetail(
	env: Env,
	request: Request,
	date: string | undefined,
	takeId: number | null,
) {
	if (!isValidTrackDate(date)) {
		throw data("Not Found", { status: 404 });
	}
	const db = drizzle(env.DB);

	const [activeRows, takes, newer, older, hero] = await Promise.all([
		db
			.select({
				id: hiphopTracks.id,
				date: hiphopTracks.date,
				type: hiphopTracks.type,
				title: hiphopTracks.title,
				style: hiphopTracks.style,
				duration: hiphopTracks.duration,
				source: hiphopTracks.source,
				r2Key: hiphopTracks.r2Key,
			})
			.from(hiphopTracks)
			.where(eq(hiphopTracks.date, date)),
		db
			.select({
				id: hiphopTrackTakes.id,
				date: hiphopTrackTakes.date,
				type: hiphopTrackTakes.type,
				title: hiphopTrackTakes.title,
				style: hiphopTrackTakes.style,
				duration: hiphopTrackTakes.duration,
				source: hiphopTrackTakes.source,
				r2Key: hiphopTrackTakes.r2Key,
				requestedBy: hiphopTrackTakes.requestedBy,
			})
			.from(hiphopTrackTakes)
			.where(eq(hiphopTrackTakes.date, date))
			.orderBy(asc(hiphopTrackTakes.createdAt), asc(hiphopTrackTakes.id)),
		db
			.select({ date: hiphopTracks.date, title: hiphopTracks.title })
			.from(hiphopTracks)
			.where(gt(hiphopTracks.date, date))
			.orderBy(asc(hiphopTracks.date))
			.limit(1),
		db
			.select({ date: hiphopTracks.date, title: hiphopTracks.title })
			.from(hiphopTracks)
			.where(lt(hiphopTracks.date, date))
			.orderBy(desc(hiphopTracks.date))
			.limit(1),
		env.HERO_BUCKET.head(`hero/${date}.png`),
	]);

	// いま使っている曲の R2 キー (同じキーのテイクが「使っている曲」)
	const activeKeys = new Set(
		activeRows.map((r) => r.r2Key).filter((k): k is string => Boolean(k)),
	);
	const takeIdByKey = new Map(takes.map((t) => [t.r2Key, t.id]));

	type Row = (typeof takes)[number] | (typeof activeRows)[number];
	const toPublic = (row: Row, rowTakeId: number | null): PublicTrack & { r2Key: string | null } => ({
		id: row.id,
		date: row.date,
		type: row.type,
		title: row.title,
		style: row.style,
		duration: row.duration,
		source: row.source,
		takeId: rowTakeId,
		isActive: row.r2Key ? activeKeys.has(row.r2Key) : false,
		r2Key: row.r2Key,
		requestedBy:
			"requestedBy" in row
				? row.requestedBy
				: (takes.find((t) => t.r2Key === row.r2Key)?.requestedBy ?? null),
	});

	let shown: Array<PublicTrack & { r2Key: string | null }>;
	if (takeId !== null) {
		const take = takes.find((t) => t.id === takeId);
		if (!take) throw data("Not Found", { status: 404 });
		shown = [toPublic(take, take.id)];
	} else if (activeRows.length > 0) {
		// インストを先に、ラップを後に並べる
		shown = activeRows
			.map((r) => toPublic(r, r.r2Key ? (takeIdByKey.get(r.r2Key) ?? null) : null))
			.sort((a, b) => (a.type === b.type ? 0 : a.type === "instrumental" ? -1 : 1));
	} else if (takes.length > 0) {
		// 使う曲が決まっていない日は、いちばん新しいテイクを出す
		const latest = takes[takes.length - 1];
		shown = [toPublic(latest, latest.id)];
	} else {
		throw data("Not Found", { status: 404 });
	}

	const shownTakeIds = new Set(shown.map((t) => t.takeId).filter(Boolean));
	// この日のほかの曲 (テイク)。いま使っている曲を先頭に、あとは作った順
	const otherTakes = takes
		.filter((t) => !shownTakeIds.has(t.id))
		.map((t) => ({
			takeId: t.id,
			title: t.title,
			duration: t.duration,
			isActive: activeKeys.has(t.r2Key),
			requestedBy: t.requestedBy,
		}))
		.sort((a, b) => Number(b.isActive) - Number(a.isActive));

	const main = shown[0];
	const isTakePage = takeId !== null;

	return {
		origin: new URL(request.url).origin,
		date,
		isTakePage,
		// 共有カードの og:url。テイクのページはテイクの URL、日付のページは日付の URL
		pagePath: isTakePage ? sharePagePath(main) : trackPagePath(date),
		tracks: shown.map(({ r2Key: _r2Key, ...t }) => t),
		main: {
			type: main.type,
			title: main.title,
			style: main.style,
			duration: main.duration,
			// 日付のページの音声は「その日に使う曲」、テイクのページはそのテイク
			audioTakeId: isTakePage ? main.takeId : null,
			mimeType: audioMimeType(main.r2Key),
		},
		otherTakes,
		hasHeroImage: hero !== null,
		newer: newer[0] ?? null,
		older: older[0] ?? null,
	};
}

export type TrackDetailData = Awaited<ReturnType<typeof loadTrackDetail>>;
