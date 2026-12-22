import { type GenerateContentResponse, GoogleGenAI } from "@google/genai";
import { drizzle } from "drizzle-orm/d1";
import { hiphopTracks } from "../app/db/schema";
import { and, desc, eq, ne } from "drizzle-orm";
import { fetchDiary } from "./workflowz";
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
 * Suno API のタスクステータスをポーリング
 */
async function pollSunoTask(
	apiKey: string,
	taskId: string,
	maxWaitMs = 300000, // 最大5分
): Promise<SunoTrackData> {
	const startTime = Date.now();
	const pollInterval = 10000; // 10秒間隔
	let lastStatus = "unknown";

	while (Date.now() - startTime < maxWaitMs) {
		await new Promise((resolve) => setTimeout(resolve, pollInterval));

		const response = await fetch(
			`${SUNO_API_BASE}/generate/record-info?taskId=${encodeURIComponent(taskId)}`,
			{
				headers: {
					Authorization: `Bearer ${apiKey}`,
				},
			},
		);

		if (!response.ok) {
			console.log(`Polling response not ok: ${response.status}, retrying...`);
			continue;
		}

		const result = (await response.json()) as SunoApiResponse<SunoRecordInfo | null>;
		if (result.code !== 200 || !result.data) {
			throw new Error(describeSunoError(result.code, result.msg));
		}

		const { status } = result.data;
		lastStatus = status;

		if (SUNO_FAILED_STATUSES.has(status)) {
			const detail = result.data.errorMessage || result.msg;
			throw new Error(`Suno API task failed (${status}): ${detail}`);
		}

		const tracks = (result.data.response?.sunoData ?? [])
			.map(normalizeSunoTrack)
			.filter((t): t is SunoTrackData => t !== null);

		if (status === "SUCCESS") {
			if (tracks.length > 0) {
				return tracks[0]; // 最初のトラックを使用
			}
			throw new Error("Suno API returned SUCCESS but no track with audio URL");
		}

		console.log(`Suno task ${taskId} status: ${status}, waiting...`);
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
	source: "diary" | "weather",
	selection: BeatSelection,
	directive: BeatDirective | null,
): Promise<{ style: string; title: string; prompt: string }> {
	const context =
		source === "diary"
			? `以下は ${dateStr} の日記です:\n${content}`
			: `以下は ${dateStr} の天気情報です:\n${content}`;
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
- mood: 日記/天気の気分やテーマを表す英語の言葉を 2〜4 個、カンマ区切り（ジャンル名・BPM・アーティスト名は入れない）${hintLine}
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

// --- メイン ---

export async function generateHiphopTrack(
	env: Env,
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

	// 1. WorkFlowz から昨日の日記を取得し、曲の指定 (#beat 行) と本文に分ける
	const rawDiary = await fetchDiary(env, yesterdayDate);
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

	// 5. ポーリングで完了を待つ
	const track = await pollSunoTask(sunoApiKey, taskId);
	console.log(
		`Track generated: ${track.title} (${track.duration}s) - ${track.audioUrl}`,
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

	// 6. 音声ファイルをダウンロードしてR2に保存
	const audioData = await downloadAudio(track.audioUrl);
	const r2Key = `hiphop/${todayDate}/instrumental.mp3`;

	await env.MUSIC_BUCKET.put(r2Key, audioData, {
		httpMetadata: {
			contentType: "audio/mpeg",
			cacheControl: "public, max-age=86400",
		},
	});
	console.log(`Saved to R2: ${r2Key}`);

	// 7. DB に記録（既存レコードがあれば上書き）
	const existing = await db
		.select()
		.from(hiphopTracks)
		.where(and(eq(hiphopTracks.date, todayDate), eq(hiphopTracks.type, "instrumental")))
		.limit(1);

	if (existing.length > 0) {
		await db
			.update(hiphopTracks)
			.set({
				r2Key,
				backupUrl: track.audioUrl,
				title: track.title || title,
				prompt: promptRecord,
				style,
				duration: Math.round(track.duration),
				diaryContent: diaryContent ?? null,
				source,
				sunoTaskId: taskId,
			})
			.where(and(eq(hiphopTracks.date, todayDate), eq(hiphopTracks.type, "instrumental")));
	} else {
		await db.insert(hiphopTracks).values({
			date: todayDate,
			type: "instrumental",
			r2Key,
			backupUrl: track.audioUrl,
			title: track.title || title,
			prompt: promptRecord,
			style,
			duration: Math.round(track.duration),
			diaryContent: diaryContent ?? null,
			source,
			sunoTaskId: taskId,
		});
	}

	console.log(`Hiphop track generation completed for ${todayDate}`);
	const sourceLabel = source === "diary" ? "日記" : "天気";
	const presetLabel = `${selection.preset.label}${selection.presetFromDirective ? "・日記で指定" : ""}`;
	const creditLabel = creditUsage ? `, ${creditUsage}` : "";
	return `Hiphopトラックを生成 (${sourceLabel}ベース: ${todayDate}, ${presetLabel}${creditLabel}) - ${track.title || title}`;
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
	const track = await pollSunoTask(sunoApiKey, taskId);
	console.log(
		`Track generated: ${track.title} (${track.duration}s) - ${track.audioUrl}`,
	);
	const creditsAfter = await tryGetSunoCredits(sunoApiKey);
	const creditUsage = describeCreditUsage(creditsBefore, creditsAfter);

	// 音声ファイルをダウンロードしてR2に保存
	const audioData = await downloadAudio(track.audioUrl);
	const r2Key = `hiphop/${targetDate}/instrumental.mp3`;

	await env.MUSIC_BUCKET.put(r2Key, audioData, {
		httpMetadata: {
			contentType: "audio/mpeg",
			cacheControl: "public, max-age=86400",
		},
	});

	// DB に記録（既存レコードがあれば上書き）
	const existing = await db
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

	if (existing.length > 0) {
		await db
			.update(hiphopTracks)
			.set({
				r2Key,
				backupUrl: track.audioUrl,
				title: customTitle,
				prompt,
				style: customStyle,
				duration: Math.round(track.duration),
				diaryContent: diaryContent ?? existing[0].diaryContent ?? null,
				source: diaryContent ? "diary" : existing[0].source,
				sunoTaskId: taskId,
			})
			.where(and(eq(hiphopTracks.date, targetDate), eq(hiphopTracks.type, "instrumental")));
	} else {
		await db.insert(hiphopTracks).values({
			date: targetDate,
			type: "instrumental",
			r2Key,
			backupUrl: track.audioUrl,
			title: customTitle,
			prompt,
			style: customStyle,
			duration: Math.round(track.duration),
			diaryContent: diaryContent ?? null,
			source: diaryContent ? "diary" : "manual",
			sunoTaskId: taskId,
		});
	}

	const creditLabel = creditUsage ? ` (${creditUsage})` : "";
	return `${targetDate} のトラックをカスタム生成しました${creditLabel} - ${customTitle}`;
}
