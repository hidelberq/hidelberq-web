import { type GenerateContentResponse, GoogleGenAI } from "@google/genai";
import { drizzle } from "drizzle-orm/d1";
import { hiphopTrackTakes, hiphopTracks } from "../app/db/schema";
import { and, desc, eq, ne } from "drizzle-orm";
import { type DiaryEntry, fetchDiaryEntries, fetchDiaryEntriesFromWorkflowz } from "./workflowz";
import { activateTake, archiveActiveTrack, hasMemberRequestTake, storeTake } from "./hiphop-takes";
import {
	type BeatDirective,
	type BeatSelection,
	composeStyle,
	DEFAULT_DURATION_RANGE,
	findPresetByStyle,
	randomDuration,
	selectBeat,
	splitBeatDirectives,
} from "../app/hiphop/beat-styles";

/**
 * 日本時間で「昨日」の日付を YYYY-MM-DD で返す
 */
function getYesterdayJST(): string {
	const now = new Date();
	const jstMs = now.getTime() + 9 * 60 * 60 * 1000 - 24 * 60 * 60 * 1000;
	const yesterday = new Date(jstMs);
	const y = yesterday.getUTCFullYear();
	const m = String(yesterday.getUTCMonth() + 1).padStart(2, "0");
	const d = String(yesterday.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

/**
 * 日本時間で「今日」の日付を YYYY-MM-DD で返す
 */
function getTodayJST(): string {
	const now = new Date();
	const jstMs = now.getTime() + 9 * 60 * 60 * 1000;
	const today = new Date(jstMs);
	const y = today.getUTCFullYear();
	const m = String(today.getUTCMonth() + 1).padStart(2, "0");
	const d = String(today.getUTCDate()).padStart(2, "0");
	return `${y}-${m}-${d}`;
}

// --- 天気フォールバック ---

async function fetchYesterdayWeather(
	ai: GoogleGenAI,
	targetDate: string,
): Promise<string> {
	const dateStr = targetDate.replace(/-/g, "/");
	const prompt = `${dateStr} の日本（東京）の天気はどうでしたか？天気、気温、特徴的な気象現象があれば教えてください。簡潔に3行程度で回答してください。`;

	const response = await ai.models.generateContent({
		model: "gemini-2.5-flash",
		contents: prompt,
		config: {
			tools: [{ googleSearch: {} }],
		},
	});

	let text = "";
	try {
		text = response.text ?? "";
	} catch {
		const parts = response.candidates?.[0]?.content?.parts;
		if (parts) {
			text = parts
				.filter((p: { text?: string }) => typeof p.text === "string")
				.map((p: { text?: string }) => p.text)
				.join("");
		}
	}
	return text || "晴れの穏やかな一日でした。";
}

// --- Suno API (sunoapi.org) ---

const SUNO_API_BASE = "https://api.sunoapi.org/api/v1";
// V4〜V5_5 は非推奨 (docs.sunoapi.org の generate-music)。V6 系のうち最新の V6_1 を使う
const SUNO_MODEL = "V6_1";
// V6 系は duration (10〜360 秒) を指定でき、省略時の既定は 20 秒とされているので毎回明示する。
// 長さは曲調ごとの範囲 (既定 150〜240 秒) からランダム、または日記の #beat で指定する
// V6 系の style は 1000 文字まで、title は 80 文字まで
const SUNO_STYLE_MAX = 1000;
const SUNO_TITLE_MAX = 80;

interface SunoApiResponse<T> {
	code: number;
	msg: string;
	data: T;
}

/** 生成済みトラックの情報（API のキー名の違いを吸収したもの） */
interface SunoTrackData {
	id: string;
	audioUrl: string;
	title: string;
	duration: number;
	/** Suno が返すスタイル (tags) */
	tags: string;
}

/**
 * record-info の sunoData の 1 件。
 * 公式ドキュメントではキーが snake_case (audio_url など) だが、
 * 実装当初は camelCase (audioUrl など) で返っていたので両方を受け付ける
 */
interface RawSunoTrack {
	id?: string;
	audioUrl?: string;
	audio_url?: string;
	sourceAudioUrl?: string;
	source_audio_url?: string;
	title?: string;
	tags?: string;
	duration?: number | string;
}

interface SunoRecordInfo {
	taskId: string;
	status: string;
	errorCode?: number | string | null;
	errorMessage?: string | null;
	response?: {
		sunoData?: RawSunoTrack[] | null;
	} | null;
}

// record-info の status のうち失敗を表すもの（公式ドキュメント記載の値 + 旧実装で見ていた値）
const SUNO_FAILED_STATUSES = new Set([
	"CREATE_TASK_FAILED",
	"GENERATE_AUDIO_FAILED",
	"CALLBACK_EXCEPTION",
	"SENSITIVE_WORD_ERROR",
	"FAILED",
	"ERROR",
]);

/**
 * Suno API のエラーコードを読みやすいメッセージにする
 */
function describeSunoError(code: number, msg: string): string {
	switch (code) {
		case 401:
			return `Suno API の認証に失敗しました（SUNO_API_KEY を確認してください）: ${msg}`;
		case 429:
			// sunoapi.org のドキュメントでは、クレジット不足時は 429 で失敗するとされている
			return `Suno API のクレジットが不足しています（sunoapi.org でチャージが必要です）: ${msg}`;
		default:
			return `Suno API error (code ${code}): ${msg}`;
	}
}

function normalizeSunoTrack(raw: RawSunoTrack): SunoTrackData | null {
	const audioUrl =
		raw.audioUrl ?? raw.audio_url ?? raw.sourceAudioUrl ?? raw.source_audio_url;
	if (!audioUrl) return null;
	const duration = Number(raw.duration);
	return {
		id: raw.id ?? "",
		audioUrl,
		title: raw.title ?? "",
		duration: Number.isFinite(duration) ? duration : 0,
		tags: raw.tags ?? "",
	};
}

/**
 * Suno API の残りクレジットを取得
 */
export async function getSunoCredits(apiKey: string): Promise<number> {
	const response = await fetch(`${SUNO_API_BASE}/generate/credit`, {
		headers: { Authorization: `Bearer ${apiKey}` },
	});
	if (!response.ok) {
		const text = await response.text();
		throw new Error(`Suno API credit error: ${response.status} ${text}`);
	}
	const result = (await response.json()) as SunoApiResponse<number>;
	if (result.code !== 200) {
		throw new Error(describeSunoError(result.code, result.msg));
	}
	return result.data;
}

/**
 * 残りクレジットを取得する。失敗しても生成は止めない (消費量の記録に使うだけ)
 */
async function tryGetSunoCredits(apiKey: string): Promise<number | null> {
	try {
		return await getSunoCredits(apiKey);
	} catch (e) {
		console.error("Failed to get Suno credits:", e);
		return null;
	}
}

/** 生成前後の残りクレジットから消費量の説明を作る */
function describeCreditUsage(before: number | null, after: number | null): string | null {
	if (before === null || after === null) return null;
	return `消費 ${before - after} クレジット (残り ${after})`;
}

/**
 * Suno API でインストゥルメンタルトラックを生成
 */
async function generateSunoTrack(
	apiKey: string,
	style: string,
	title: string,
	durationSeconds: number,
): Promise<string> {
	const response = await fetch(`${SUNO_API_BASE}/generate`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Authorization: `Bearer ${apiKey}`,
		},
		body: JSON.stringify({
			customMode: true,
			instrumental: true,
			style: style.slice(0, SUNO_STYLE_MAX),
			title: title.slice(0, SUNO_TITLE_MAX),
			model: SUNO_MODEL,
			duration: durationSeconds,
			callBackUrl: "https://hidelberq.com/api/suno-callback",
		}),
	});

	if (!response.ok) {
		const text = await response.text();
		throw new Error(`Suno API generate error: ${response.status} ${text}`);
	}

	const result = (await response.json()) as SunoApiResponse<{
		taskId: string;
	} | null>;
	if (result.code !== 200 || !result.data?.taskId) {
		throw new Error(describeSunoError(result.code, result.msg));
	}
	return result.data.taskId;
}

/**
 * Suno API のタスクの状態を 1 回取得する。失敗ステータスなら例外、HTTP エラーなら null
 */
async function fetchSunoRecord(
	apiKey: string,
	taskId: string,
): Promise<{ status: string; tracks: SunoTrackData[] } | null> {
	const response = await fetch(
		`${SUNO_API_BASE}/generate/record-info?taskId=${encodeURIComponent(taskId)}`,
		{
			headers: {
				Authorization: `Bearer ${apiKey}`,
			},
		},
	);

	if (!response.ok) {
		console.log(`record-info response not ok: ${response.status}`);
		return null;
	}

	const result = (await response.json()) as SunoApiResponse<SunoRecordInfo | null>;
	if (result.code !== 200 || !result.data) {
		throw new Error(describeSunoError(result.code, result.msg));
	}

	const { status } = result.data;
	if (SUNO_FAILED_STATUSES.has(status)) {
		const detail = result.data.errorMessage || result.msg;
		throw new Error(`Suno API task failed (${status}): ${detail}`);
	}

	const tracks = (result.data.response?.sunoData ?? [])
		.map(normalizeSunoTrack)
		.filter((t): t is SunoTrackData => t !== null);
	return { status, tracks };
}

/**
 * Suno API のタスクステータスをポーリングし、できたトラックをすべて返す
 * (Suno は 1 回の生成で 2 曲ほど返すので、2 曲目以降も候補として保存する)
 */
async function pollSunoTask(
	apiKey: string,
	taskId: string,
	maxWaitMs = 300000, // 最大5分
): Promise<SunoTrackData[]> {
	const startTime = Date.now();
	const pollInterval = 10000; // 10秒間隔
	let lastStatus = "unknown";

	while (Date.now() - startTime < maxWaitMs) {
		await new Promise((resolve) => setTimeout(resolve, pollInterval));

		const record = await fetchSunoRecord(apiKey, taskId);
		if (!record) {
			console.log("Polling response not ok, retrying...");
			continue;
		}
		lastStatus = record.status;

		if (record.status === "SUCCESS") {
			if (record.tracks.length > 0) {
				return record.tracks;
			}
			throw new Error("Suno API returned SUCCESS but no track with audio URL");
		}

		console.log(`Suno task ${taskId} status: ${record.status}, waiting...`);
	}

	throw new Error(
		`Suno API task ${taskId} timed out after ${maxWaitMs}ms (last status: ${lastStatus})`,
	);
}

/**
 * URLから音声ファイルをダウンロード
 */
async function downloadAudio(url: string): Promise<ArrayBuffer> {
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`Failed to download audio: ${response.status}`);
	}
	return response.arrayBuffer();
}

// --- Gemini プロンプト生成 ---

function readGeminiText(response: GenerateContentResponse): string {
	try {
		return response.text ?? "";
	} catch {
		const parts = response.candidates?.[0]?.content?.parts;
		if (!parts) return "";
		return parts
			.filter((p: { text?: string }) => typeof p.text === "string")
			.map((p: { text?: string }) => p.text)
			.join("");
	}
}

/**
 * 日記/天気内容と、決めた曲調から Hiphop トラックのスタイルとタイトルを生成する。
 * ジャンル・BPM・楽器はコードで決め (ランダム or 日記の指定)、Gemini には気分の言葉とタイトルだけを考えさせる。
 */
async function buildTrackPrompt(
	ai: GoogleGenAI,
	content: string,
	dateStr: string,
	source: "diary" | "weather" | "request",
	selection: BeatSelection,
	directive: BeatDirective | null,
): Promise<{ style: string; title: string; prompt: string }> {
	const context =
		source === "diary"
			? `以下は ${dateStr} の日記です:\n${content}`
			: source === "weather"
				? `以下は ${dateStr} の天気情報です:\n${content}`
				: `以下は ${dateStr} の曲へのリクエストです:\n${content}`;
	const titleLine = directive?.title
		? `\n- 曲のタイトルは「${directive.title}」に決まっている。タイトルの情景やテーマも mood に反映する（title にはこのタイトルをそのまま入れる）`
		: "";
	const hintLine = directive?.hint
		? `\n- 作者からの指定: 「${directive.hint}」。これを英語の Suno 向けスタイルタグに直して hint に入れる（曲調の指定と矛盾しない範囲で）`
		: "\n- 作者からの指定は無いので hint は空文字";

	const generationPrompt = `${context}

上記の内容を元に、Hiphopインストゥルメンタルトラックの情報を生成してください。

曲調はすでに決まっています:
- ジャンル: ${selection.preset.genre}
- BPM: ${selection.bpm}
- 楽器: ${selection.instruments.join(", ")}

要件:
- mood: 日記/天気の気分やテーマを表す英語の言葉を 2〜4 個、カンマ区切り（ジャンル名・BPM・アーティスト名は入れない）${titleLine}${hintLine}
- title: 日本語で、日記の内容を反映した短いもの（10文字以内）
- JSON形式のみを出力（説明不要）

出力例:
{"mood": "nostalgic, rainy night, hopeful", "hint": "", "title": "雨の帰り道"}`;

	const response = await ai.models.generateContent({
		model: "gemini-2.5-flash",
		contents: generationPrompt,
	});
	const text = readGeminiText(response);

	let mood = "";
	let hint = "";
	let title = "";
	try {
		const jsonMatch = text.match(/\{[\s\S]*\}/);
		if (jsonMatch) {
			const parsed = JSON.parse(jsonMatch[0]) as { mood?: unknown; hint?: unknown; title?: unknown };
			mood = typeof parsed.mood === "string" ? parsed.mood : "";
			hint = typeof parsed.hint === "string" ? parsed.hint : "";
			title = typeof parsed.title === "string" ? parsed.title.trim() : "";
		}
	} catch (e) {
		console.error("Failed to parse Gemini response as JSON:", e);
	}

	// ジャンル・BPM を先頭に置き、作者の指定 → 楽器 → 気分の順に詰める (長くなりすぎたら後ろから落ちる)
	const style = composeStyle([
		selection.preset.genre,
		`${selection.bpm}bpm`,
		"instrumental",
		hint,
		selection.instruments.join(", "),
		mood,
	]);

	return {
		style,
		title: directive?.title || title || `${dateStr} のビート`,
		prompt: JSON.stringify({
			preset: selection.preset.id,
			presetFrom: selection.presetFromDirective ? "diary" : "random",
			bpm: selection.bpm,
			durationSeconds: selection.durationSeconds,
			directive: directive?.raw ?? null,
			gemini: text.trim(),
		}),
	};
}

/** 直近のトラック (今日以外) の曲調。ランダムで同じ曲調が続かないようにする */
async function findPreviousPresetId(
	db: ReturnType<typeof drizzle>,
	todayDate: string,
): Promise<string | null> {
	const rows = await db
		.select({ style: hiphopTracks.style })
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.type, "instrumental"), ne(hiphopTracks.date, todayDate)))
		.orderBy(desc(hiphopTracks.date))
		.limit(1);
	return findPresetByStyle(rows[0]?.style)?.id ?? null;
}

/**
 * 生成できた曲をすべてテイクとして保存し、1 曲目をその日に使う曲にする。
 * 前の曲はテイクとして残るので、生成し直しても消えない。
 */
async function saveGeneratedTracks(
	env: Env,
	db: ReturnType<typeof drizzle>,
	date: string,
	tracks: SunoTrackData[],
	meta: {
		title: string;
		prompt: string;
		style: string;
		diaryContent: string | null;
		source: string;
		sunoTaskId: string;
	},
): Promise<void> {
	await archiveActiveTrack(db, date);
	for (const [index, track] of tracks.entries()) {
		const audio = await downloadAudio(track.audioUrl);
		const take = await storeTake(env, db, {
			date,
			audio,
			backupUrl: track.audioUrl,
			title: track.title || meta.title,
			prompt: meta.prompt,
			style: meta.style,
			duration: Math.round(track.duration),
			diaryContent: meta.diaryContent,
			source: meta.source,
			sunoTaskId: meta.sunoTaskId,
			sunoAudioId: track.id || null,
		});
		if (index === 0) {
			await activateTake(db, take);
		}
	}
}

// --- ほかのメンバーの #beat ---

const OWNER_HANDLE = "hidelberq";
// ほかのメンバーの #beat から作る曲の 1 日の上限 (1 曲 12 クレジットほど使うため)
const MAX_MEMBER_REQUESTS_PER_DAY = 3;

/**
 * ほかのメンバーの日記の #beat 行から曲を作り、テイクとして保存する (その日に使う曲は切り替えない)。
 * 公開ページに出るので、その人の日記の本文は使わず・保存せず、#beat 行の指定だけで作る。
 * 1 人 1 日 1 回まで (同じ日に生成し直してもクレジットを使い直さない)。
 */
async function generateMemberRequestTrack(
	env: Env,
	ai: GoogleGenAI,
	db: ReturnType<typeof drizzle>,
	sunoApiKey: string,
	todayDate: string,
	handle: string,
	directive: BeatDirective,
	force = false,
): Promise<string> {
	if (!force && (await hasMemberRequestTake(db, todayDate, handle))) {
		return `@${handle}: 作成済みのためスキップ`;
	}
	const selection = selectBeat(directive);
	const { style, title, prompt } = await buildTrackPrompt(
		ai,
		`@${handle} さんの指定: ${directive.raw}`,
		todayDate,
		"request",
		selection,
		directive,
	);
	console.log(`Member request @${handle}: ${selection.preset.id}, ${style}, ${title}`);
	const taskId = await generateSunoTrack(sunoApiKey, style, title, selection.durationSeconds);
	console.log(`Suno task created for @${handle}: ${taskId}`);
	const tracks = await pollSunoTask(sunoApiKey, taskId);
	const promptRecord = JSON.stringify({
		...(JSON.parse(prompt) as Record<string, unknown>),
		model: SUNO_MODEL,
		requestedBy: handle,
	});
	for (const track of tracks) {
		const audio = await downloadAudio(track.audioUrl);
		await storeTake(env, db, {
			date: todayDate,
			audio,
			backupUrl: track.audioUrl,
			title: track.title || title,
			prompt: promptRecord,
			style,
			duration: Math.round(track.duration),
			diaryContent: null,
			source: "request",
			sunoTaskId: taskId,
			sunoAudioId: track.id || null,
			requestedBy: handle,
		});
	}
	return `@${handle}: ${selection.preset.label} - ${title} (${tracks.length} 曲)`;
}

/** ほかのメンバーの #beat 指定を集める (上限つき) */
function collectMemberDirectives(entries: DiaryEntry[]): Array<{ handle: string; directive: BeatDirective }> {
	const requests: Array<{ handle: string; directive: BeatDirective }> = [];
	for (const entry of entries) {
		if (entry.handle === OWNER_HANDLE) continue;
		const { directive } = splitBeatDirectives(entry.text);
		if (directive) requests.push({ handle: entry.handle, directive });
	}
	if (requests.length > MAX_MEMBER_REQUESTS_PER_DAY) {
		console.log(
			`Member requests limited: ${requests.map((r) => r.handle).join(", ")} → first ${MAX_MEMBER_REQUESTS_PER_DAY}`,
		);
	}
	return requests.slice(0, MAX_MEMBER_REQUESTS_PER_DAY);
}

// --- メイン ---

/**
 * 毎朝の Hiphop トラック生成。
 * - hidelberq の日記 (無ければ天気) から 1 回生成し、その日に使う曲にする
 * - ほかのメンバーの日記に #beat 行があれば、その人のぶんも作ってテイクとして残す
 */
export async function generateHiphopTrack(
	env: Env,
): Promise<string | null> {
	const sunoApiKey = env.SUNO_API_KEY;
	const geminiApiKey = env.GEMINI_API_KEY;
	if (!sunoApiKey || !geminiApiKey) {
		return generateOwnerTrack(env, []);
	}
	const ai = new GoogleGenAI({ apiKey: geminiApiKey });
	const db = drizzle(env.DB);
	const entries = await fetchDiaryEntries(env, getYesterdayJST());

	let ownerResult: string | null = null;
	let ownerError: unknown = null;
	try {
		ownerResult = await generateOwnerTrack(env, entries);
	} catch (e) {
		ownerError = e;
	}

	// ほかのメンバーのぶんは並べて作る (どれかが失敗しても、ほかは残す)
	const todayDate = getTodayJST();
	const requests = collectMemberDirectives(entries);
	const memberResults = await Promise.allSettled(
		requests.map(({ handle, directive }) =>
			generateMemberRequestTrack(env, ai, db, sunoApiKey, todayDate, handle, directive),
		),
	);
	const memberLines = memberResults.map((r, i) =>
		r.status === "fulfilled"
			? r.value
			: `@${requests[i].handle}: 失敗 (${r.reason instanceof Error ? r.reason.message : String(r.reason)})`,
	);
	const memberSummary = memberLines.length > 0 ? ` / リクエスト: ${memberLines.join(", ")}` : "";

	if (ownerError) {
		const message = ownerError instanceof Error ? ownerError.message : String(ownerError);
		throw new Error(`${message}${memberSummary}`);
	}
	return ownerResult === null ? null : `${ownerResult}${memberSummary}`;
}

/** hidelberq の日記 (無ければ天気) から曲を作り、その日に使う曲にする */
async function generateOwnerTrack(
	env: Env,
	entries: DiaryEntry[],
): Promise<string | null> {
	const sunoApiKey = env.SUNO_API_KEY;
	if (!sunoApiKey) {
		console.log("SUNO_API_KEY is not set, skipping hiphop track generation");
		return null;
	}

	const geminiApiKey = env.GEMINI_API_KEY;
	if (!geminiApiKey) {
		console.log(
			"GEMINI_API_KEY is not set, skipping hiphop track generation",
		);
		return null;
	}

	const ai = new GoogleGenAI({ apiKey: geminiApiKey });
	const db = drizzle(env.DB);
	const yesterdayDate = getYesterdayJST();
	const todayDate = getTodayJST();

	console.log(
		`Generating hiphop track for today ${todayDate} based on yesterday ${yesterdayDate}`,
	);

	// 1. 昨日の hidelberq の日記を、曲の指定 (#beat 行) と本文に分ける
	const rawDiary = entries.find((e) => e.handle === OWNER_HANDLE)?.text ?? null;
	const { diary, directive } = splitBeatDirectives(rawDiary ?? "");
	const diaryContent = diary || null;
	let source: "diary" | "weather" = "diary";
	if (directive) {
		console.log(`Beat directive found: ${directive.raw}`);
	}

	// 2. 日記がなければ天気にフォールバック (#beat 行だけの日も、指定は使いつつ気分は天気から)
	let contentForPrompt: string;
	if (diaryContent) {
		contentForPrompt = diaryContent;
		source = "diary";
		console.log("Using diary content for hiphop track");
	} else {
		contentForPrompt = await fetchYesterdayWeather(ai, yesterdayDate);
		source = "weather";
		console.log("Using weather fallback for hiphop track");
	}

	// 3. 曲調を決め (指定が無ければランダム、前日と同じ曲調は避ける)、Gemini でスタイル・タイトルを生成
	const selection = selectBeat(directive, {
		excludePresetId: await findPreviousPresetId(db, todayDate),
	});
	console.log(
		`Beat preset: ${selection.preset.id} (${selection.presetFromDirective ? "diary" : "random"}), ${selection.bpm}bpm, ${selection.durationSeconds}s`,
	);
	const { style, title, prompt } = await buildTrackPrompt(
		ai,
		contentForPrompt,
		todayDate,
		source,
		selection,
		directive,
	);
	console.log(`Track style: ${style}, title: ${title}`);

	// 4. Suno API でトラック生成 (前後の残りクレジットで 1 曲あたりの消費を記録する)
	const creditsBefore = await tryGetSunoCredits(sunoApiKey);
	const taskId = await generateSunoTrack(sunoApiKey, style, title, selection.durationSeconds);
	console.log(`Suno task created: ${taskId}`);

	// 5. ポーリングで完了を待つ (Suno は 1 回で 2 曲ほど返す)
	const tracks = await pollSunoTask(sunoApiKey, taskId);
	const track = tracks[0];
	console.log(
		`Generated ${tracks.length} track(s): ${track.title} (${track.duration}s) - ${track.audioUrl}`,
	);
	const creditsAfter = await tryGetSunoCredits(sunoApiKey);
	const creditUsage = describeCreditUsage(creditsBefore, creditsAfter);
	if (creditUsage) console.log(`Suno credits: ${creditUsage}`);
	const promptRecord = JSON.stringify({
		...(JSON.parse(prompt) as Record<string, unknown>),
		model: SUNO_MODEL,
		creditsBefore,
		creditsAfter,
	});

	// 6. すべての曲をテイクとして R2・DB に保存し、1 曲目をその日の曲にする (前の曲は残る)
	await saveGeneratedTracks(env, db, todayDate, tracks, {
		title,
		prompt: promptRecord,
		style,
		diaryContent: diaryContent ?? null,
		source,
		sunoTaskId: taskId,
	});

	console.log(`Hiphop track generation completed for ${todayDate}`);
	const sourceLabel = source === "diary" ? "日記" : "天気";
	const presetLabel = `${selection.preset.label}${selection.presetFromDirective ? "・日記で指定" : ""}`;
	const creditLabel = creditUsage ? `, ${creditUsage}` : "";
	const takeLabel = tracks.length > 1 ? `, 候補 ${tracks.length} 曲` : "";
	return `Hiphopトラックを生成 (${sourceLabel}ベース: ${todayDate}, ${presetLabel}${creditLabel}${takeLabel}) - ${track.title || title}`;
}

/**
 * カスタムスタイル・タイトルでトラックを生成する（デバッグ用）
 */
export async function generateHiphopTrackWithPrompt(
	env: Env,
	customStyle: string,
	customTitle: string,
	targetDate: string,
	diaryContent?: string | null,
): Promise<string> {
	const sunoApiKey = env.SUNO_API_KEY;
	if (!sunoApiKey) {
		throw new Error("SUNO_API_KEY is not set");
	}

	const db = drizzle(env.DB);
	// 日記は公開ページに出るので、#beat 行が混ざっていたら外しておく
	if (diaryContent) {
		diaryContent = splitBeatDirectives(diaryContent).diary || null;
	}

	console.log(`Generating hiphop track for ${targetDate} with custom prompt`);
	console.log(`Style: ${customStyle}, Title: ${customTitle}`);

	// Suno API でトラック生成
	const creditsBefore = await tryGetSunoCredits(sunoApiKey);
	const durationSeconds = randomDuration(DEFAULT_DURATION_RANGE);
	const taskId = await generateSunoTrack(sunoApiKey, customStyle, customTitle, durationSeconds);
	console.log(`Suno task created: ${taskId}`);

	// ポーリングで完了を待つ
	const tracks = await pollSunoTask(sunoApiKey, taskId);
	console.log(`Generated ${tracks.length} track(s) for ${targetDate}`);
	const creditsAfter = await tryGetSunoCredits(sunoApiKey);
	const creditUsage = describeCreditUsage(creditsBefore, creditsAfter);

	// 日記が渡されなければ、いまの曲の日記・ソースを引き継ぐ
	const [existing] = await db
		.select()
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.date, targetDate), eq(hiphopTracks.type, "instrumental")))
		.limit(1);

	const prompt = JSON.stringify({
		style: customStyle,
		title: customTitle,
		model: SUNO_MODEL,
		durationSeconds,
		creditsBefore,
		creditsAfter,
	});

	// すべての曲をテイクとして保存し、1 曲目をその日の曲にする (前の曲は残る)
	await saveGeneratedTracks(env, db, targetDate, tracks, {
		title: customTitle,
		prompt,
		style: customStyle,
		diaryContent: diaryContent ?? existing?.diaryContent ?? null,
		source: diaryContent ? "diary" : (existing?.source ?? "manual"),
		sunoTaskId: taskId,
	});

	const creditLabel = creditUsage ? ` (${creditUsage})` : "";
	return `${targetDate} のトラックをカスタム生成しました${creditLabel} - ${customTitle}`;
}

/**
 * 過去の Suno タスクの曲を取り込み、テイクとして保存する (デバッグ用)。
 * 使う曲は切り替えない。Suno 側のファイルは生成から 14 日ほどで消える。
 */
export async function importSunoTaskTakes(
	env: Env,
	targetDate: string,
	taskId: string,
): Promise<string> {
	const sunoApiKey = env.SUNO_API_KEY;
	if (!sunoApiKey) {
		throw new Error("SUNO_API_KEY is not set");
	}
	const db = drizzle(env.DB);

	const record = await fetchSunoRecord(sunoApiKey, taskId);
	if (!record) {
		throw new Error("Suno API の record-info を取得できませんでした");
	}
	if (record.status !== "SUCCESS" || record.tracks.length === 0) {
		throw new Error(`Suno タスクに取り込める曲がありません (status: ${record.status})`);
	}

	// 同じ曲をもう取り込んでいたら飛ばす
	const already = new Set(
		(
			await db
				.select({ sunoAudioId: hiphopTrackTakes.sunoAudioId })
				.from(hiphopTrackTakes)
				.where(eq(hiphopTrackTakes.sunoTaskId, taskId))
		).map((t) => t.sunoAudioId),
	);

	// 日記・ソースは、その日のいまの曲から引き継ぐ
	const [active] = await db
		.select()
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.date, targetDate), eq(hiphopTracks.type, "instrumental")))
		.limit(1);
	await archiveActiveTrack(db, targetDate);

	const imported: string[] = [];
	for (const track of record.tracks) {
		if (track.id && already.has(track.id)) continue;
		const audio = await downloadAudio(track.audioUrl);
		const take = await storeTake(env, db, {
			date: targetDate,
			audio,
			backupUrl: track.audioUrl,
			title: track.title || null,
			prompt: JSON.stringify({ importedFromSunoTask: taskId }),
			style: track.tags || null,
			duration: Math.round(track.duration),
			diaryContent: active?.diaryContent ?? null,
			source: active?.source ?? "manual",
			sunoTaskId: taskId,
			sunoAudioId: track.id || null,
		});
		imported.push(take.title ?? `#${take.id}`);
	}

	if (imported.length === 0) {
		return `${targetDate}: このタスクの曲はすでに取り込み済みです`;
	}
	return `${targetDate} に ${imported.length} 曲をテイクとして取り込みました (${imported.join(", ")})。「これを使う」で切り替えられます`;
}

/** YYYY-MM-DD の前日 */
function previousDate(date: string): string {
	const d = new Date(`${date}T00:00:00Z`);
	d.setUTCDate(d.getUTCDate() - 1);
	return d.toISOString().slice(0, 10);
}

/**
 * メンバーの #beat から、指定した日の曲を作り直す (デバッグ用)。
 * その日の曲は前日の日記から作るので、前日の日記の #beat 行を読み直す。前に作った曲はテイクとして残る。
 */
export async function regenerateMemberRequest(
	env: Env,
	trackDate: string,
	handle: string,
): Promise<string> {
	const sunoApiKey = env.SUNO_API_KEY;
	const geminiApiKey = env.GEMINI_API_KEY;
	if (!sunoApiKey || !geminiApiKey) {
		throw new Error("SUNO_API_KEY / GEMINI_API_KEY が設定されていません");
	}
	const diaryDate = previousDate(trackDate);
	const entries = await fetchDiaryEntriesFromWorkflowz(env, diaryDate);
	const entry = entries.find((e) => e.handle === handle);
	const directive = entry ? splitBeatDirectives(entry.text).directive : null;
	if (!directive) {
		throw new Error(`${diaryDate} の @${handle} の日記に #beat 行がありません`);
	}
	const ai = new GoogleGenAI({ apiKey: geminiApiKey });
	const db = drizzle(env.DB);
	const result = await generateMemberRequestTrack(
		env,
		ai,
		db,
		sunoApiKey,
		trackDate,
		handle,
		directive,
		true,
	);
	return `${trackDate} の曲を作り直しました: ${result}`;
}
