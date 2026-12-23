import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq, inArray } from "drizzle-orm";
import { hiphopTrackTakes, hiphopTracks } from "../app/db/schema";
import { buildTakeR2Key } from "../app/hiphop/track-filename";

/**
 * Hiphop トラックの「テイク」(候補) の保存と切り替え。
 *
 * - 生成した曲はテイクごとに別の R2 キー (hiphop/日付/日付_曲名_短いID.mp3) へ保存し、前の曲を上書きしない
 * - hiphop_tracks の行が「その日に使う曲」で、どのテイクを使うかは切り替えられる
 * - いま使っているテイクは、hiphop_tracks.r2_key と同じ r2_key を持つテイク
 */

type Db = ReturnType<typeof drizzle>;
export type HiphopTake = typeof hiphopTrackTakes.$inferSelect;

export interface NewTakeInput {
	date: string;
	audio: ArrayBuffer;
	backupUrl: string | null;
	title: string | null;
	prompt: string | null;
	style: string | null;
	duration: number | null;
	diaryContent: string | null;
	source: string;
	sunoTaskId: string | null;
	sunoAudioId: string | null;
	/** ほかのメンバーの #beat から作った曲なら、その人の @名前 */
	requestedBy?: string | null;
}

/**
 * いま使っている曲がテイクとして残っていなければ、テイクとして登録する。
 * (テイク機能より前に作った曲や、マイグレーション後に手で入れた曲を消さないため)
 */
export async function archiveActiveTrack(db: Db, date: string): Promise<void> {
	const [active] = await db
		.select()
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.date, date), eq(hiphopTracks.type, "instrumental")))
		.limit(1);
	if (!active?.r2Key) return;

	const [existing] = await db
		.select({ id: hiphopTrackTakes.id })
		.from(hiphopTrackTakes)
		.where(eq(hiphopTrackTakes.r2Key, active.r2Key))
		.limit(1);
	if (existing) return;

	await db.insert(hiphopTrackTakes).values({
		date,
		type: "instrumental",
		r2Key: active.r2Key,
		backupUrl: active.backupUrl,
		title: active.title,
		prompt: active.prompt,
		style: active.style,
		duration: active.duration,
		diaryContent: active.diaryContent,
		source: active.source,
		sunoTaskId: active.sunoTaskId,
		createdAt: active.createdAt,
	});
}

/** 音声を R2 に保存し、テイクとして登録する (使う曲は切り替えない) */
export async function storeTake(env: Env, db: Db, input: NewTakeInput): Promise<HiphopTake> {
	// 「日付_曲名_短いID」の名前で保存する (同じ日に何度作っても上書きしない)
	const r2Key = buildTakeR2Key(input.date, input.title, input.sunoAudioId);
	await env.MUSIC_BUCKET.put(r2Key, input.audio, {
		httpMetadata: {
			contentType: "audio/mpeg",
			cacheControl: "public, max-age=31536000, immutable",
		},
	});

	const [take] = await db
		.insert(hiphopTrackTakes)
		.values({
			date: input.date,
			type: "instrumental",
			r2Key,
			backupUrl: input.backupUrl,
			title: input.title,
			prompt: input.prompt,
			style: input.style,
			duration: input.duration,
			diaryContent: input.diaryContent,
			source: input.source,
			sunoTaskId: input.sunoTaskId,
			sunoAudioId: input.sunoAudioId,
			requestedBy: input.requestedBy ?? null,
		})
		.returning();
	console.log(`Saved take ${take.id} to R2: ${r2Key}`);
	return take;
}

/** テイクをその日に使う曲にする (hiphop_tracks の行を作るか更新する) */
export async function activateTake(db: Db, take: HiphopTake): Promise<void> {
	const values = {
		r2Key: take.r2Key,
		backupUrl: take.backupUrl,
		title: take.title,
		prompt: take.prompt,
		style: take.style,
		duration: take.duration,
		diaryContent: take.diaryContent,
		source: take.source,
		sunoTaskId: take.sunoTaskId,
	};
	const [existing] = await db
		.select({ id: hiphopTracks.id })
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.date, take.date), eq(hiphopTracks.type, "instrumental")))
		.limit(1);

	if (existing) {
		await db.update(hiphopTracks).set(values).where(eq(hiphopTracks.id, existing.id));
	} else {
		await db.insert(hiphopTracks).values({ date: take.date, type: "instrumental", ...values });
	}
}

/** テイク ID を指定して、その日に使う曲を切り替える */
export async function selectTake(env: Env, takeId: number): Promise<HiphopTake> {
	const db = drizzle(env.DB);
	const [take] = await db
		.select()
		.from(hiphopTrackTakes)
		.where(eq(hiphopTrackTakes.id, takeId))
		.limit(1);
	if (!take) throw new Error(`テイク ${takeId} が見つかりません`);

	await archiveActiveTrack(db, take.date);
	await activateTake(db, take);
	return take;
}

/** 指定した日付のテイクを新しい順に取得する (デバッグページ用) */
export async function listTakes(db: Db, dates: string[]): Promise<HiphopTake[]> {
	if (dates.length === 0) return [];
	return db
		.select()
		.from(hiphopTrackTakes)
		.where(and(inArray(hiphopTrackTakes.date, dates), eq(hiphopTrackTakes.type, "instrumental")))
		.orderBy(desc(hiphopTrackTakes.createdAt), desc(hiphopTrackTakes.id));
}

/** テイクを 1 件取得する (音声配信用) */
export async function getTake(db: Db, takeId: number): Promise<HiphopTake | null> {
	const [take] = await db
		.select()
		.from(hiphopTrackTakes)
		.where(eq(hiphopTrackTakes.id, takeId))
		.limit(1);
	return take ?? null;
}

/** 指定した R2 キーを使っているテイクがあるか (削除時にファイルを残すかの判定) */
export async function isTakeFile(db: Db, r2Key: string): Promise<boolean> {
	const [take] = await db
		.select({ id: hiphopTrackTakes.id })
		.from(hiphopTrackTakes)
		.where(eq(hiphopTrackTakes.r2Key, r2Key))
		.limit(1);
	return Boolean(take);
}

/** その日、そのメンバーの #beat から作った曲がもうあるか (1 人 1 日 1 回にするため) */
export async function hasMemberRequestTake(db: Db, date: string, handle: string): Promise<boolean> {
	const [take] = await db
		.select({ id: hiphopTrackTakes.id })
		.from(hiphopTrackTakes)
		.where(and(eq(hiphopTrackTakes.date, date), eq(hiphopTrackTakes.requestedBy, handle)))
		.limit(1);
	return Boolean(take);
}
