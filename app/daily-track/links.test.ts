import { describe, expect, test } from "bun:test";
import {
	audioMimeType,
	buildShareDescription,
	escapeHtml,
	formatTrackDuration,
	isValidTrackDate,
	parseTakeId,
	recordPagePath,
	sharePagePath,
	summarizeStyle,
	takePagePath,
	trackAudioPath,
	trackDownloadPath,
	trackEmbedPath,
	trackPagePath,
} from "./links";

describe("isValidTrackDate", () => {
	test("YYYY-MM-DD の実在する日付だけ通す", () => {
		expect(isValidTrackDate("2026-12-23")).toBe(true);
		expect(isValidTrackDate("2024-02-29")).toBe(true);
		expect(isValidTrackDate("2026-02-30")).toBe(false);
		expect(isValidTrackDate("2026-1-3")).toBe(false);
		expect(isValidTrackDate("audio")).toBe(false);
		expect(isValidTrackDate(undefined)).toBe(false);
	});
});

describe("パス", () => {
	test("詳細ページ・埋め込み・ダウンロード", () => {
		expect(trackPagePath("2026-12-23")).toBe("/daily-track/2026-12-23");
		expect(trackEmbedPath("2026-12-23")).toBe("/daily-track/2026-12-23/embed");
		expect(trackEmbedPath("2026-12-23", "rap")).toBe("/daily-track/2026-12-23/embed?type=rap");
		expect(trackDownloadPath("2026-12-23", "instrumental")).toBe(
			"/daily-track/audio/2026-12-23/instrumental?download=1",
		);
	});

	test("同じ日に複数の曲があるときはテイク ID で 1 曲を指す", () => {
		expect(takePagePath("2026-12-23", 42)).toBe("/daily-track/2026-12-23/take/42");
		expect(sharePagePath({ date: "2026-12-23", takeId: 42 })).toBe("/daily-track/2026-12-23/take/42");
		expect(sharePagePath({ date: "2026-05-09", takeId: null })).toBe("/daily-track/2026-05-09");
		expect(trackAudioPath("2026-12-23", "instrumental", 42)).toBe(
			"/daily-track/audio/2026-12-23/instrumental?take=42",
		);
		expect(trackAudioPath("2026-12-23", "instrumental", null)).toBe(
			"/daily-track/audio/2026-12-23/instrumental",
		);
		expect(trackDownloadPath("2026-12-23", "instrumental", 42)).toBe(
			"/daily-track/audio/2026-12-23/instrumental?take=42&download=1",
		);
		expect(trackEmbedPath("2026-12-23", "instrumental", 42)).toBe(
			"/daily-track/2026-12-23/embed?take=42",
		);
	});

	test("parseTakeId は正の整数だけ", () => {
		expect(parseTakeId("42")).toBe(42);
		expect(parseTakeId("0")).toBeNull();
		expect(parseTakeId("-1")).toBeNull();
		expect(parseTakeId("4.2")).toBeNull();
		expect(parseTakeId("abc")).toBeNull();
		expect(parseTakeId(null)).toBeNull();
	});
});

describe("audioMimeType", () => {
	test("m4a は audio/mp4、それ以外は audio/mpeg", () => {
		expect(audioMimeType("hiphop/2026-01-01/instrumental.m4a")).toBe("audio/mp4");
		expect(audioMimeType("hiphop/2026-12-23/2026-12-23_視界良好_abcd1234.mp3")).toBe("audio/mpeg");
		expect(audioMimeType(null)).toBe("audio/mpeg");
	});
});

describe("formatTrackDuration", () => {
	test("分:秒", () => {
		expect(formatTrackDuration(140)).toBe("2:20");
		expect(formatTrackDuration(65.6)).toBe("1:06");
		expect(formatTrackDuration(null)).toBe("--:--");
	});
});

describe("共有カードの説明", () => {
	test("曲調と BPM だけを出し、雰囲気の言葉は出さない", () => {
		const style = "boom bap hip hop, dusty drums, 90 bpm, instrumental, 雨の帰り道, vinyl crackle, upright bass, melancholic";
		expect(summarizeStyle(style)).toBe("ブーンバップ / 90 BPM");
		const description = buildShareDescription({ date: "2026-12-23", style, duration: 150 });
		expect(description).toContain("2026-12-23");
		expect(description).toContain("ブーンバップ / 90 BPM");
		expect(description).toContain("2:30");
		expect(description).not.toContain("雨の帰り道");
		expect(description).not.toContain("melancholic");
	});

	test("候補にない古いスタイルは先頭のタグを使う", () => {
		expect(summarizeStyle("lofi hip hop, chill, 85bpm")).toBe("lofi hip hop / 85 BPM");
		expect(summarizeStyle(null)).toBeNull();
		expect(buildShareDescription({ date: "2026-05-09", style: null, duration: null })).toBe(
			"2026-05-09 — hidelberq の日替わり AI Hiphop ビート",
		);
	});
});

describe("escapeHtml", () => {
	test("タグと引用符をエスケープする", () => {
		expect(escapeHtml(`<script>"x"&'y'</script>`)).toBe(
			"&lt;script&gt;&quot;x&quot;&amp;&#39;y&#39;&lt;/script&gt;",
		);
	});
});

describe("recordPagePath", () => {
	test("曲のページ (テイクがわかればテイクのページ) に ?record=1 を付ける", () => {
		expect(recordPagePath({ date: "2026-12-23", takeId: 12 })).toBe("/daily-track/2026-12-23/take/12?record=1");
		expect(recordPagePath({ date: "2026-12-23", takeId: null })).toBe("/daily-track/2026-12-23?record=1");
	});
});
