/**
 * 「歌を録る」(daily-track の詳細ページ) で使う、ブラウザの API に依存しない小さな関数群。
 * 録った歌をトラックのどこに置くか・音量の自動調整・WAV への書き出し・ファイル名を決める。
 * テストしやすいよう、ここでは AudioContext などには触らない。
 */

import { sanitizeTitleForFilename } from "../hiphop/track-filename";

/** AudioWorklet から届く録音の断片 (startFrame は AudioContext の currentFrame) */
export type RecordedChunk = {
	startFrame: number;
	samples: Float32Array;
};

/**
 * 断片をつなげて 1 本の歌にする。
 * 断片は通常すき間なく並ぶが、取りこぼし (メインスレッドが詰まったときなど) があっても
 * 時間がずれないよう、すき間は無音で埋め、重なりは後の断片で上書きする。
 */
export function joinChunks(chunks: RecordedChunk[]): RecordedChunk {
	if (chunks.length === 0) return { startFrame: 0, samples: new Float32Array(0) };
	const sorted = [...chunks].sort((a, b) => a.startFrame - b.startFrame);
	const startFrame = sorted[0].startFrame;
	const endFrame = Math.max(...sorted.map((c) => c.startFrame + c.samples.length));
	const samples = new Float32Array(endFrame - startFrame);
	for (const c of sorted) {
		samples.set(c.samples, c.startFrame - startFrame);
	}
	return { startFrame, samples };
}

/**
 * 歌をトラックの何秒目から鳴らすか。
 *
 * 録音はトラックより少し前から始まるので、そのぶん前 (マイナス) から始まる。
 * さらに、イヤホンに音が届くまでの遅れとマイクの遅れのぶんだけ歌は後ろにずれて録れるので、
 * latencyMs だけ前に戻す。Bluetooth イヤホンだと 150〜300ms ほど遅れる。
 */
export function vocalStartInMix(
	vocalStartFrame: number,
	trackStartFrame: number,
	sampleRate: number,
	latencyMs: number,
): number {
	return (vocalStartFrame - trackStartFrame) / sampleRate - latencyMs / 1000;
}

/**
 * 歌の音量をそろえる倍率。いちばん大きいところが target になるよう上げ下げする。
 * ほとんど無音のとき (マイクが拾えていない) にノイズだけを大きくしないよう、上げすぎない。
 */
export function normalizeGain(samples: Float32Array, target = 0.9, maxGain = 8): number {
	let peak = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = Math.abs(samples[i]);
		if (v > peak) peak = v;
	}
	if (peak < 1e-4) return 1;
	return Math.min(maxGain, target / peak);
}

/** 録音のいちばん大きい音 (0〜1)。マイクが拾えているかの目安に使う */
export function peakLevel(samples: Float32Array): number {
	let peak = 0;
	for (let i = 0; i < samples.length; i++) {
		const v = Math.abs(samples[i]);
		if (v > peak) peak = v;
	}
	return Math.min(1, peak);
}

/**
 * 16bit PCM の WAV に書き出す。channels はチャンネルごとの波形 (長さは同じ)。
 * mp3 にはブラウザだけでは書き出せないので WAV にする (3 分のステレオで 30MB ほど)。
 */
export function encodeWav(channels: Float32Array[], sampleRate: number): ArrayBuffer {
	const numChannels = channels.length;
	const length = numChannels > 0 ? channels[0].length : 0;
	const bytesPerSample = 2;
	const blockAlign = numChannels * bytesPerSample;
	const dataSize = length * blockAlign;
	const buffer = new ArrayBuffer(44 + dataSize);
	const view = new DataView(buffer);

	const writeAscii = (offset: number, text: string) => {
		for (let i = 0; i < text.length; i++) view.setUint8(offset + i, text.charCodeAt(i));
	};

	writeAscii(0, "RIFF");
	view.setUint32(4, 36 + dataSize, true);
	writeAscii(8, "WAVE");
	writeAscii(12, "fmt ");
	view.setUint32(16, 16, true); // fmt チャンクの長さ
	view.setUint16(20, 1, true); // PCM
	view.setUint16(22, numChannels, true);
	view.setUint32(24, sampleRate, true);
	view.setUint32(28, sampleRate * blockAlign, true);
	view.setUint16(32, blockAlign, true);
	view.setUint16(34, bytesPerSample * 8, true);
	writeAscii(36, "data");
	view.setUint32(40, dataSize, true);

	let offset = 44;
	for (let i = 0; i < length; i++) {
		for (let ch = 0; ch < numChannels; ch++) {
			const s = Math.max(-1, Math.min(1, channels[ch][i]));
			view.setInt16(offset, s < 0 ? Math.round(s * 0x8000) : Math.round(s * 0x7fff), true);
			offset += bytesPerSample;
		}
	}
	return buffer;
}

/** 書き出すファイルの名前。「日付_曲名_with-vocal.wav」(歌だけなら _vocal) */
export function buildVocalMixFileName(
	date: string,
	title: string | null | undefined,
	kind: "mix" | "vocal",
): string {
	const safeTitle = sanitizeTitleForFilename(title) || "daily-track";
	const suffix = kind === "mix" ? "with-vocal" : "vocal";
	return `${date}_${safeTitle}_${suffix}.wav`;
}

/** 秒を「m:ss」に (録音中の経過時間の表示用) */
export function formatClock(seconds: number): string {
	const total = Math.max(0, Math.floor(seconds));
	const m = Math.floor(total / 60);
	const s = total % 60;
	return `${m}:${s.toString().padStart(2, "0")}`;
}

/**
 * 残響 (リバーブ) のインパルス応答。指数的に小さくなるノイズを左右別々に作る。
 * random を渡せるのはテストのため。
 */
export function makeReverbImpulse(
	sampleRate: number,
	seconds = 1.8,
	decay = 3,
	random: () => number = Math.random,
): [Float32Array, Float32Array] {
	const length = Math.max(1, Math.floor(sampleRate * seconds));
	const left = new Float32Array(length);
	const right = new Float32Array(length);
	for (let i = 0; i < length; i++) {
		const env = (1 - i / length) ** decay;
		left[i] = (random() * 2 - 1) * env;
		right[i] = (random() * 2 - 1) * env;
	}
	return [left, right];
}

/** 遅れ補正のつまみの範囲 (ms) */
export const LATENCY_MIN_MS = -200;
export const LATENCY_MAX_MS = 800;

export function clampLatencyMs(ms: number): number {
	if (!Number.isFinite(ms)) return 0;
	return Math.round(Math.max(LATENCY_MIN_MS, Math.min(LATENCY_MAX_MS, ms)));
}
