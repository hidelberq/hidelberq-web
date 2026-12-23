import { describe, expect, it } from "bun:test";
import {
	buildVocalMixFileName,
	clampLatencyMs,
	encodeWav,
	formatClock,
	joinChunks,
	makeReverbImpulse,
	normalizeGain,
	peakLevel,
	vocalStartInMix,
} from "./vocal-mix";

describe("joinChunks", () => {
	it("並んだ断片をそのままつなぐ", () => {
		const joined = joinChunks([
			{ startFrame: 100, samples: new Float32Array([1, 2]) },
			{ startFrame: 102, samples: new Float32Array([3, 4]) },
		]);
		expect(joined.startFrame).toBe(100);
		expect(Array.from(joined.samples)).toEqual([1, 2, 3, 4]);
	});

	it("順番が入れ替わっていても位置で並べ、すき間は無音で埋める", () => {
		const joined = joinChunks([
			{ startFrame: 105, samples: new Float32Array([5]) },
			{ startFrame: 100, samples: new Float32Array([1, 2]) },
		]);
		expect(joined.startFrame).toBe(100);
		expect(Array.from(joined.samples)).toEqual([1, 2, 0, 0, 0, 5]);
	});

	it("空なら長さ 0", () => {
		expect(joinChunks([]).samples.length).toBe(0);
	});
});

describe("vocalStartInMix", () => {
	it("録音がトラックより先に始まったぶん、マイナスから始まる", () => {
		// 48000Hz で 0.3 秒 (14400 フレーム) 前から録音
		expect(vocalStartInMix(0, 14400, 48000, 0)).toBeCloseTo(-0.3, 6);
	});

	it("遅れの補正ぶん前に戻す", () => {
		expect(vocalStartInMix(0, 14400, 48000, 200)).toBeCloseTo(-0.5, 6);
		expect(vocalStartInMix(48000, 0, 48000, 250)).toBeCloseTo(0.75, 6);
	});
});

describe("normalizeGain / peakLevel", () => {
	it("いちばん大きいところを 0.9 にそろえる", () => {
		expect(normalizeGain(new Float32Array([0.1, -0.45, 0.2]))).toBeCloseTo(2, 6);
		expect(normalizeGain(new Float32Array([1.8]))).toBeCloseTo(0.5, 6);
	});

	it("小さすぎる録音は 8 倍まで、ほぼ無音ならそのまま", () => {
		expect(normalizeGain(new Float32Array([0.01]))).toBe(8);
		expect(normalizeGain(new Float32Array([0, 0.00001]))).toBe(1);
	});

	it("peakLevel は絶対値の最大 (1 まで)", () => {
		expect(peakLevel(new Float32Array([0.2, -0.6]))).toBeCloseTo(0.6, 6);
		expect(peakLevel(new Float32Array([2]))).toBe(1);
	});
});

describe("encodeWav", () => {
	it("16bit PCM ステレオのヘッダーと中身を書く", () => {
		const left = new Float32Array([0, 1, -1]);
		const right = new Float32Array([0.5, 2, -2]);
		const buf = encodeWav([left, right], 44100);
		const view = new DataView(buf);
		const ascii = (o: number, n: number) =>
			String.fromCharCode(...new Uint8Array(buf, o, n));
		expect(ascii(0, 4)).toBe("RIFF");
		expect(ascii(8, 4)).toBe("WAVE");
		expect(ascii(36, 4)).toBe("data");
		expect(view.getUint16(22, true)).toBe(2); // チャンネル数
		expect(view.getUint32(24, true)).toBe(44100);
		expect(view.getUint16(34, true)).toBe(16);
		expect(view.getUint32(40, true)).toBe(3 * 2 * 2);
		expect(buf.byteLength).toBe(44 + 12);
		// 左右交互に並ぶ。はみ出した値は切り詰める
		expect(view.getInt16(44, true)).toBe(0);
		expect(view.getInt16(46, true)).toBe(Math.round(0.5 * 0x7fff));
		expect(view.getInt16(48, true)).toBe(0x7fff);
		expect(view.getInt16(50, true)).toBe(0x7fff);
		expect(view.getInt16(52, true)).toBe(-0x8000);
		expect(view.getInt16(54, true)).toBe(-0x8000);
	});
});

describe("buildVocalMixFileName", () => {
	it("日付_曲名_with-vocal.wav", () => {
		expect(buildVocalMixFileName("2026-12-23", "視界良好", "mix")).toBe(
			"2026-12-23_視界良好_with-vocal.wav",
		);
		expect(buildVocalMixFileName("2026-12-23", "雨の/帰り道", "vocal")).toBe(
			"2026-12-23_雨の-帰り道_vocal.wav",
		);
	});

	it("曲名が無ければ daily-track", () => {
		expect(buildVocalMixFileName("2026-12-23", null, "mix")).toBe(
			"2026-12-23_daily-track_with-vocal.wav",
		);
	});
});

describe("ほか", () => {
	it("formatClock", () => {
		expect(formatClock(0)).toBe("0:00");
		expect(formatClock(125.9)).toBe("2:05");
		expect(formatClock(-3)).toBe("0:00");
	});

	it("clampLatencyMs は範囲内に丸める", () => {
		expect(clampLatencyMs(1234)).toBe(800);
		expect(clampLatencyMs(-999)).toBe(-200);
		expect(clampLatencyMs(152.4)).toBe(152);
		expect(clampLatencyMs(Number.NaN)).toBe(0);
	});

	it("リバーブは左右別で、だんだん小さくなる", () => {
		let n = 0;
		const [l, r] = makeReverbImpulse(1000, 1, 3, () => ((n++ % 2) === 0 ? 1 : 0));
		expect(l.length).toBe(1000);
		expect(r.length).toBe(1000);
		expect(Math.abs(l[0])).toBeGreaterThan(Math.abs(l[900]));
	});
});
