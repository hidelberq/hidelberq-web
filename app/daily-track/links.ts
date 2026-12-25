/**
 * Daily Hiphop Track の URL・共有用テキストを組み立てる小さな関数群。
 * 一覧ページ・曲の詳細ページ・埋め込みプレーヤー・プレーヤー (ブラウザ) から使うので、外部依存を持たせない。
 */

import { findPresetByStyle } from "../hiphop/beat-styles";

export type TrackType = "instrumental" | "rap";

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isValidTrackDate(date: string | undefined | null): date is string {
	if (!date || !DATE_RE.test(date)) return false;
	const d = new Date(`${date}T00:00:00Z`);
	return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === date;
}

/** その日に使っている曲のページ (/debug で使う曲を切り替えると中身が変わる) */
export function trackPagePath(date: string): string {
	return `/daily-track/${date}`;
}

/** テイク (1 曲) ごとのページ。同じ日に複数の曲があっても、この URL は 1 曲を指し続ける */
export function takePagePath(date: string, takeId: number): string {
	return `/daily-track/${date}/take/${takeId}`;
}

/** 共有・リンクに使う URL。テイクがわかればテイクのページ (曲を切り替えても変わらない) */
export function sharePagePath(track: { date: string; takeId?: number | null }): string {
	return track.takeId ? takePagePath(track.date, track.takeId) : trackPagePath(track.date);
}

/** 曲のページで「この曲で歌を録る」を開いた状態にする URL (一覧のボタンから) */
export function recordPagePath(track: { date: string; takeId?: number | null }): string {
	return `${sharePagePath(track)}?record=1`;
}

function withQuery(path: string, query: Record<string, string | number | null | undefined>): string {
	const params = Object.entries(query)
		.filter(([, v]) => v !== null && v !== undefined && v !== "")
		.map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`);
	return params.length > 0 ? `${path}?${params.join("&")}` : path;
}

/** 埋め込み用の小さなプレーヤー (twitter:player 用) */
export function trackEmbedPath(
	date: string,
	type: TrackType = "instrumental",
	takeId?: number | null,
): string {
	return withQuery(`/daily-track/${date}/embed`, {
		type: type === "rap" ? "rap" : null,
		take: takeId ?? null,
	});
}

/** 音声ファイル。テイクを指定しなければ、その日に使っている曲 */
export function trackAudioPath(date: string, type: string, takeId?: number | null): string {
	return withQuery(`/daily-track/audio/${date}/${type}`, { take: takeId ?? null });
}

/** ダウンロード用 (Content-Disposition: attachment で返る) */
export function trackDownloadPath(date: string, type: string, takeId?: number | null): string {
	return withQuery(`/daily-track/audio/${date}/${type}`, { take: takeId ?? null, download: 1 });
}

/** URL のテイク ID (正の整数) を読む */
export function parseTakeId(value: string | null | undefined): number | null {
	if (!value || !/^\d{1,10}$/.test(value)) return null;
	const n = Number(value);
	return n > 0 ? n : null;
}

/** その日のヒーロー画像 (共有カードのサムネイルに使う) */
export function heroImagePath(date: string): string {
	return `/hero-image/${date}`;
}

/** R2 キーの拡張子から音声の MIME タイプを決める (古い曲には m4a がある) */
export function audioMimeType(r2Key: string | null | undefined): string {
	return r2Key?.toLowerCase().endsWith(".m4a") ? "audio/mp4" : "audio/mpeg";
}

export function formatTrackDuration(seconds: number | null | undefined): string {
	if (!seconds || seconds <= 0) return "--:--";
	const total = Math.round(seconds);
	const m = Math.floor(total / 60);
	const s = total % 60;
	return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * 保存済みのスタイル文字列から「曲調の名前 / BPM」の短い説明を作る。
 * スタイルには雰囲気の言葉も入っているので、共有カードには曲調と BPM だけを出す。
 */
export function summarizeStyle(style: string | null | undefined): string | null {
	if (!style) return null;
	const preset = findPresetByStyle(style);
	const genre = preset?.label ?? style.split(",")[0]?.trim() ?? "";
	const bpm = style.match(/(\d{2,3})\s*bpm/i)?.[1];
	const parts = [genre, bpm ? `${bpm} BPM` : null].filter(
		(p): p is string => Boolean(p),
	);
	return parts.length > 0 ? parts.join(" / ") : null;
}

/** 共有カード (OGP) の説明文。日記の中身は入れない */
export function buildShareDescription(track: {
	date: string;
	style: string | null;
	duration: number | null;
}): string {
	const parts = [track.date, summarizeStyle(track.style)];
	if (track.duration) parts.push(formatTrackDuration(track.duration));
	const head = parts.filter(Boolean).join(" ・ ");
	return `${head} — hidelberq の日替わり AI Hiphop ビート`;
}

/** HTML の属性・本文に入れる文字列のエスケープ (埋め込みプレーヤーを文字列で組むため) */
export function escapeHtml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&#39;");
}
