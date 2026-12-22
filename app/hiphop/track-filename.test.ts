import { describe, expect, it } from "bun:test";
import {
	attachmentContentDisposition,
	buildDownloadFileName,
	buildTakeR2Key,
	sanitizeTitleForFilename,
	shortTrackId,
} from "./track-filename";

describe("sanitizeTitleForFilename", () => {
	it("日本語はそのまま残す", () => {
		expect(sanitizeTitleForFilename("視界良好")).toBe("視界良好");
	});

	it("パスや URL で困る記号と空白は「-」にする", () => {
		expect(sanitizeTitleForFilename("雨の/帰り道? #2")).toBe("雨の-帰り道-2");
		expect(sanitizeTitleForFilename("  ../夜 ")).toBe("夜");
	});

	it("全角英数や全角スペースもそろえる", () => {
		expect(sanitizeTitleForFilename("ＡＢＣ　１２３")).toBe("ABC-123");
	});

	it("長すぎる曲名は 40 文字で切る (絵文字を途中で切らない)", () => {
		const long = "🎧".repeat(50);
		const result = sanitizeTitleForFilename(long);
		expect(Array.from(result).length).toBe(40);
		expect(result).toBe("🎧".repeat(40));
	});

	it("空や記号だけなら空文字", () => {
		expect(sanitizeTitleForFilename(null)).toBe("");
		expect(sanitizeTitleForFilename("///")).toBe("");
	});
});

describe("buildTakeR2Key", () => {
	it("日付_曲名_短いID の形にする", () => {
		expect(buildTakeR2Key("2026-12-23", "視界良好", "1a2b3c4d-5e6f-7a8b")).toBe(
			"hiphop/2026-12-23/2026-12-23_視界良好_1a2b3c4d.mp3",
		);
	});

	it("同じ日・同じ曲名でも Suno の曲 ID が違えば別のキーになる", () => {
		const a = buildTakeR2Key("2026-12-23", "視界良好", "aaaa1111-x");
		const b = buildTakeR2Key("2026-12-23", "視界良好", "bbbb2222-x");
		expect(a).not.toBe(b);
	});

	it("曲名が無ければ日付と ID だけ", () => {
		expect(buildTakeR2Key("2026-12-23", "", "abcdef12")).toBe("hiphop/2026-12-23/2026-12-23_abcdef12.mp3");
	});

	it("Suno の曲 ID が無ければ時刻から ID を作る", () => {
		expect(shortTrackId(null, 1_700_000_000_000)).toBe((1_700_000_000_000).toString(36));
	});
});

describe("ダウンロード名", () => {
	it("日付_曲名.拡張子", () => {
		expect(buildDownloadFileName("2026-12-23", "視界良好", "mp3", "instrumental")).toBe("2026-12-23_視界良好.mp3");
		expect(buildDownloadFileName("2026-12-23", null, "mp3", "instrumental")).toBe("2026-12-23_instrumental.mp3");
	});

	it("日本語名は filename* で渡し、英数字の予備名も付ける", () => {
		const header = attachmentContentDisposition("2026-12-23_視界良好.mp3", "2026-12-23-instrumental.mp3");
		expect(header).toBe(
			`attachment; filename="2026-12-23-instrumental.mp3"; filename*=UTF-8''${encodeURIComponent("2026-12-23_視界良好.mp3")}`,
		);
	});
});
