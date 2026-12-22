import { GoogleGenAI } from "@google/genai";
import { drizzle } from "drizzle-orm/d1";
import { hiphopTracks } from "../app/db/schema";
import { and, eq } from "drizzle-orm";
import { fetchDiary } from "./workflowz";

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
// V4 は非推奨だが後方互換のため受け付けられている。変更すると曲調や消費クレジットが変わるので据え置く
const SUNO_MODEL = "V4";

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
 * Suno API でインストゥルメンタルトラックを生成
 */
async function generateSunoTrack(
	apiKey: string,
	style: string,
	title: string,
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
			// V4 の style は 200 文字まで、title は 80 文字まで
			style: style.slice(0, 200),
			title: title.slice(0, 80),
			model: SUNO_MODEL,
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

/**
 * 日記/天気内容からHiphopトラックのスタイルとタイトルを生成
 */
async function buildTrackPrompt(
	ai: GoogleGenAI,
	content: string,
	dateStr: string,
	source: "diary" | "weather",
): Promise<{ style: string; title: string; prompt: string }> {
	const context =
		source === "diary"
			? `以下は ${dateStr} の日記です:\n${content}`
			: `以下は ${dateStr} の天気情報です:\n${content}`;

	const generationPrompt = `${context}

上記の内容を元に、Hiphopインストゥルメンタルトラックの情報を生成してください。

要件:
- 日記/天気の内容の気分やテーマを反映したHiphopビートのスタイルを考える
- スタイルは英語で、Suno AI の音楽生成に適した形式にする
- タイトルは日本語で、日記の内容を反映した短いもの（10文字以内）
- JSON形式のみを出力（説明不要）

出力例:
{"style": "lo-fi hip-hop, chill trap, jazzy beats, 85bpm", "title": "雨の帰り道"}`;

	const response = await ai.models.generateContent({
		model: "gemini-2.5-flash",
		contents: generationPrompt,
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

	try {
		// JSON部分を抽出
		const jsonMatch = text.match(/\{[\s\S]*\}/);
		if (jsonMatch) {
			const parsed = JSON.parse(jsonMatch[0]) as {
				style: string;
				title: string;
			};
			return {
				style: parsed.style,
				title: parsed.title,
				prompt: text.trim(),
			};
		}
	} catch (e) {
		console.error("Failed to parse Gemini response as JSON:", e);
	}

	// フォールバック
	return {
		style: "hip-hop, boom bap, jazzy, chill vibes, 90bpm",
		title: `${dateStr} のビート`,
		prompt: text.trim() || "default hip-hop beat",
	};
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

	// 1. WorkFlowz から昨日の日記を取得
	const diaryContent = await fetchDiary(env, yesterdayDate);
	let source: "diary" | "weather" = "diary";

	// 2. 日記がなければ天気にフォールバック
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

	// 3. Gemini でスタイル・タイトルを生成
	const { style, title, prompt } = await buildTrackPrompt(
		ai,
		contentForPrompt,
		todayDate,
		source,
	);
	console.log(`Track style: ${style}, title: ${title}`);

	// 4. Suno API でトラック生成
	const taskId = await generateSunoTrack(sunoApiKey, style, title);
	console.log(`Suno task created: ${taskId}`);

	// 5. ポーリングで完了を待つ
	const track = await pollSunoTask(sunoApiKey, taskId);
	console.log(
		`Track generated: ${track.title} (${track.duration}s) - ${track.audioUrl}`,
	);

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
				prompt,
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
			prompt,
			style,
			duration: Math.round(track.duration),
			diaryContent: diaryContent ?? null,
			source,
			sunoTaskId: taskId,
		});
	}

	console.log(`Hiphop track generation completed for ${todayDate}`);
	const sourceLabel = source === "diary" ? "日記" : "天気";
	return `Hiphopトラックを生成 (${sourceLabel}ベース: ${todayDate}) - ${track.title || title}`;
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

	console.log(`Generating hiphop track for ${targetDate} with custom prompt`);
	console.log(`Style: ${customStyle}, Title: ${customTitle}`);

	// Suno API でトラック生成
	const taskId = await generateSunoTrack(sunoApiKey, customStyle, customTitle);
	console.log(`Suno task created: ${taskId}`);

	// ポーリングで完了を待つ
	const track = await pollSunoTask(sunoApiKey, taskId);
	console.log(
		`Track generated: ${track.title} (${track.duration}s) - ${track.audioUrl}`,
	);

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

	const prompt = JSON.stringify({ style: customStyle, title: customTitle });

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

	return `${targetDate} のトラックをカスタム生成しました - ${customTitle}`;
}
