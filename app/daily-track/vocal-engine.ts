/**
 * 「歌を録る」の音まわり (ブラウザ専用)。トラックを鳴らしながらマイクを録り、歌とトラックを重ねて聴き、mp3 / WAV に書き出す。
 *
 * - トラックと歌は同じ AudioContext の時計で扱う。トラックを鳴らし始めるフレームと、
 *   AudioWorklet が録った各断片のフレームがわかるので、サンプル単位で位置を揃えられる
 * - イヤホンに音が届く遅れ・マイクの遅れは、ブラウザが教えてくれる値を初期値にし、つまみで直せるようにする
 * - 書き出しは OfflineAudioContext で、聴いたときと同じつなぎ方 (音量・リバーブ) で作り、選んだ範囲だけを切り出す
 * - マイクを使わずに、トラックを切り出して書き出すだけもできる
 *
 * サーバーには何も送らない。録った歌はこのページを開いているあいだだけブラウザの中にある。
 */

import {
	applyFades,
	clampRange,
	encodeWav,
	floatToInt16,
	joinChunks,
	makeReverbImpulse,
	normalizeGain,
	peakLevel,
	timelinePeaks,
	vocalStartInMix,
	type ExportFormat,
	type ExportKind,
	type ExportRange,
	type RecordedChunk,
} from "./vocal-mix";

export type MixSettings = {
	/** トラックの音量 (1 = そのまま) */
	trackGain: number;
	/** 歌の音量 (自動でそろえたあとの倍率) */
	vocalGain: number;
	/** リバーブの量 0〜1 */
	reverb: number;
	/** 歌を前に戻す量 (ms) */
	latencyMs: number;
};

export type RecordedVocal = {
	/** 音量をそろえたあとの歌 (モノラル) */
	buffer: AudioBuffer;
	/** 録音を始めたフレームと、トラックを鳴らし始めたフレームの差 (秒)。遅れ補正の前 */
	rawOffsetSeconds: number;
	/** そろえる前のいちばん大きい音 (0〜1)。小さすぎたらマイクを確かめてもらう */
	rawPeak: number;
	/** 録った長さ (秒) */
	seconds: number;
};

/** 書き出したときの切り口のフェード (秒)。切ったところで「プツッ」と鳴らないように */
const EDGE_FADE_SECONDS = 0.01;
/** トラックを鳴らし始めるまでの余裕 (秒)。この間に録音を始めておく */
const START_LEAD_SECONDS = 0.3;
/** mp3 のビットレート (kbps)。SNS や配信サービスにそのまま上げられる音質 */
const MP3_KBPS = 192;

type MixNodes = {
	trackGain: GainNode;
	vocalGain: GainNode;
	dry: GainNode;
	wet: GainNode;
	sources: AudioBufferSourceNode[];
};

type MicParts = {
	stream: MediaStream;
	source: MediaStreamAudioSourceNode;
	recorder: AudioWorkletNode;
	monitorGain: GainNode;
};

/** Safari の navigator.audioSession (型定義に無いので読み替える)。無いブラウザでは何もしない */
function setAudioSessionType(type: "play-and-record" | "auto") {
	const nav = navigator as Navigator & { audioSession?: { type: string } };
	try {
		if (nav.audioSession) nav.audioSession.type = type;
	} catch {
		// 対応していない
	}
}

/** マイクなしで切り出すだけならこれで足りる */
export function isAudioEditingSupported(): boolean {
	if (typeof window === "undefined") return false;
	return typeof AudioContext !== "undefined" && typeof OfflineAudioContext !== "undefined";
}

export function isVocalRecordingSupported(): boolean {
	return (
		isAudioEditingSupported() &&
		typeof navigator !== "undefined" &&
		!!navigator.mediaDevices?.getUserMedia &&
		typeof AudioWorkletNode !== "undefined"
	);
}

/** トラック・歌・リバーブのつなぎ方。再生 (AudioContext) と書き出し (OfflineAudioContext) で共通 */
function buildMixGraph(
	ctx: BaseAudioContext,
	destination: AudioNode,
	track: AudioBuffer,
	vocal: RecordedVocal | null,
	impulse: AudioBuffer,
	settings: MixSettings,
	when: number,
	fromSeconds: number,
	includeTrack: boolean,
	untilSeconds?: number,
): MixNodes {
	const trackGain = ctx.createGain();
	trackGain.gain.value = includeTrack ? settings.trackGain : 0;
	trackGain.connect(destination);

	const vocalGain = ctx.createGain();
	vocalGain.gain.value = settings.vocalGain;
	// 声の大小をならす (小さい声を聞こえやすく、急に大きい声で割れないように)
	const compressor = ctx.createDynamicsCompressor();
	compressor.threshold.value = -20;
	compressor.knee.value = 12;
	compressor.ratio.value = 3;
	compressor.attack.value = 0.005;
	compressor.release.value = 0.2;
	vocalGain.connect(compressor);

	const dry = ctx.createGain();
	dry.gain.value = 1;
	compressor.connect(dry);
	dry.connect(destination);

	const convolver = ctx.createConvolver();
	convolver.buffer = impulse;
	const wet = ctx.createGain();
	wet.gain.value = settings.reverb * 0.6;
	compressor.connect(convolver);
	convolver.connect(wet);
	wet.connect(destination);

	const sources: AudioBufferSourceNode[] = [];
	const stopAt = untilSeconds !== undefined ? when + (untilSeconds - fromSeconds) : undefined;

	if (includeTrack && fromSeconds < track.duration) {
		const trackSource = ctx.createBufferSource();
		trackSource.buffer = track;
		trackSource.connect(trackGain);
		trackSource.start(when, fromSeconds);
		if (stopAt !== undefined) trackSource.stop(stopAt);
		sources.push(trackSource);
	}

	if (vocal) {
		const vocalSource = ctx.createBufferSource();
		vocalSource.buffer = vocal.buffer;
		vocalSource.connect(vocalGain);
		// 歌がトラックの何秒目から始まるか (マイナスなら歌の頭を切って鳴らす)
		const pos = vocal.rawOffsetSeconds - settings.latencyMs / 1000;
		const offsetInVocal = fromSeconds - pos;
		let started = false;
		if (offsetInVocal < 0) {
			vocalSource.start(when - offsetInVocal);
			started = true;
		} else if (offsetInVocal < vocal.buffer.duration) {
			vocalSource.start(when, offsetInVocal);
			started = true;
		}
		if (started) {
			if (stopAt !== undefined) vocalSource.stop(Math.max(when, stopAt));
			sources.push(vocalSource);
		}
	}

	return { trackGain, vocalGain, dry, wet, sources };
}

/** 書き出し中に、メインスレッドを少し空けて画面を止めない */
function yieldToBrowser(): Promise<void> {
	return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * 書き出した波形をファイルにする。mp3 は 3 分で 10 秒以上かかることがあるので、少しずつ進めて onProgress (0〜1) で知らせる
 */
export async function encodeAudio(
	channels: Float32Array[],
	sampleRate: number,
	format: ExportFormat,
	onProgress?: (ratio: number) => void,
): Promise<Blob> {
	if (format === "wav") {
		onProgress?.(1);
		return new Blob([encodeWav(channels, sampleRate)], { type: "audio/wav" });
	}

	// mp3 のエンコーダーは使うときだけ読み込む (ページを開くだけなら読み込まない)
	const { Mp3Encoder } = await import("@breezystack/lamejs");
	const left = floatToInt16(channels[0]);
	const right = floatToInt16(channels[1] ?? channels[0]);
	const encoder = new Mp3Encoder(2, sampleRate, MP3_KBPS);
	const parts: Uint8Array[] = [];
	const frame = 1152;
	const framesPerYield = 200;
	let sinceYield = 0;
	for (let i = 0; i < left.length; i += frame) {
		const chunk = encoder.encodeBuffer(left.subarray(i, i + frame), right.subarray(i, i + frame));
		if (chunk.length > 0) parts.push(chunk.slice());
		if (++sinceYield >= framesPerYield) {
			sinceYield = 0;
			onProgress?.(i / left.length);
			await yieldToBrowser();
		}
	}
	const tail = encoder.flush();
	if (tail.length > 0) parts.push(tail.slice());
	onProgress?.(1);
	return new Blob(parts as BlobPart[], { type: "audio/mpeg" });
}

export class VocalSession {
	readonly ctx: AudioContext;
	readonly track: AudioBuffer;
	private readonly mic: MicParts | null;
	private readonly impulse: AudioBuffer;
	/** ブラウザが教えてくれる遅れ (ms)。つまみの初期値 */
	readonly estimatedLatencyMs: number;

	private chunks: RecordedChunk[] = [];
	private recordingTrackSource: AudioBufferSourceNode | null = null;
	private trackStartFrame = 0;
	private stopResolver: (() => void) | null = null;
	private preview: MixNodes | null = null;
	private previewStartedAt = 0;
	private previewFrom = 0;
	private trackPeaksCache: { bins: number; peaks: Float32Array } | null = null;

	vocal: RecordedVocal | null = null;
	/** トラックが最後まで (範囲を決めて聴いているときは範囲の終わりまで) 鳴り終わったとき */
	onEnded: (() => void) | null = null;

	private constructor(args: {
		ctx: AudioContext;
		track: AudioBuffer;
		mic: MicParts | null;
		impulse: AudioBuffer;
		estimatedLatencyMs: number;
	}) {
		this.ctx = args.ctx;
		this.track = args.track;
		this.mic = args.mic;
		this.impulse = args.impulse;
		this.estimatedLatencyMs = args.estimatedLatencyMs;

		if (this.mic) {
			this.mic.recorder.port.onmessage = (event: MessageEvent) => {
				const msg = event.data as
					| { type: "chunk"; startFrame: number; samples: Float32Array }
					| { type: "stopped" };
				if (msg.type === "chunk") {
					this.chunks.push({ startFrame: msg.startFrame, samples: msg.samples });
				} else if (msg.type === "stopped") {
					this.stopResolver?.();
					this.stopResolver = null;
				}
			};
		}
	}

	/**
	 * トラックを読み込む。useMic ならマイクの許可ももらう。ボタンを押したときに呼ぶ。
	 * iPhone の Safari では、マイクを使っている間は音を鳴らしてよいので、マイクの許可をもらってから AudioContext を作る。
	 * マイクを使わないときは、ボタンを押した流れのうちに AudioContext を作る (あとからだと音が鳴らないため、この前に await を挟まない)。
	 */
	static async open(
		trackUrl: string,
		options: { earphones: boolean; useMic: boolean },
	): Promise<VocalSession> {
		let stream: MediaStream | null = null;
		let ctx: AudioContext | null = null;

		if (options.useMic) {
			// iPhone の Safari (16.4 以降) は、録音しながら鳴らすことを先に伝えておくと、消音スイッチで音が消えない
			setAudioSessionType("play-and-record");
			// イヤホンで歌うなら、エコー除去・ノイズ除去・自動音量は切る (声がこもったり途切れたりしないように)。
			// スピーカーで鳴らすならエコー除去を入れて、トラックが歌に混ざりにくくする
			try {
				stream = await navigator.mediaDevices.getUserMedia({
					audio: {
						echoCancellation: !options.earphones,
						noiseSuppression: !options.earphones,
						autoGainControl: false,
						channelCount: 1,
					},
				});
			} catch (e) {
				setAudioSessionType("auto");
				throw e;
			}
		}

		try {
			ctx = new AudioContext({ latencyHint: "interactive" });
			const audioCtx = ctx;
			if (audioCtx.state !== "running") await audioCtx.resume().catch(() => {});

			const [track] = await Promise.all([
				fetch(trackUrl)
					.then((res) => {
						if (!res.ok) throw new Error(`トラックを読み込めませんでした (${res.status})`);
						return res.arrayBuffer();
					})
					.then((data) => audioCtx.decodeAudioData(data)),
				stream ? audioCtx.audioWorklet.addModule("/vocal-recorder-worklet.js") : Promise.resolve(),
			]);

			let mic: MicParts | null = null;
			let inputLatency: number | undefined;
			if (stream) {
				const source = audioCtx.createMediaStreamSource(stream);
				const recorder = new AudioWorkletNode(audioCtx, "vocal-recorder", {
					numberOfInputs: 1,
					numberOfOutputs: 1,
					outputChannelCount: [1],
				});
				source.connect(recorder);
				// 出力をつながないと process が呼ばれないブラウザがあるので、音を出さずにつなぐ
				const silent = audioCtx.createGain();
				silent.gain.value = 0;
				recorder.connect(silent);
				silent.connect(audioCtx.destination);

				// 自分の声をイヤホンで聴く (既定は切る。遅れて聞こえて歌いにくいことがあるため)
				const monitorGain = audioCtx.createGain();
				monitorGain.gain.value = 0;
				source.connect(monitorGain);
				monitorGain.connect(audioCtx.destination);
				mic = { stream, source, recorder, monitorGain };

				// latency は Chrome などが返す (型定義には無いので読み替える)
				inputLatency = (
					stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined
				)?.latency;
			}

			const [left, right] = makeReverbImpulse(audioCtx.sampleRate);
			const impulse = audioCtx.createBuffer(2, left.length, audioCtx.sampleRate);
			impulse.getChannelData(0).set(left);
			impulse.getChannelData(1).set(right);

			const outputLatency = (audioCtx as AudioContext & { outputLatency?: number }).outputLatency;
			const estimatedSeconds =
				(audioCtx.baseLatency || 0) +
				(typeof outputLatency === "number" ? outputLatency : 0) +
				(typeof inputLatency === "number" ? inputLatency : 0);

			return new VocalSession({
				ctx: audioCtx,
				track,
				mic,
				impulse,
				estimatedLatencyMs: Math.round(estimatedSeconds * 1000),
			});
		} catch (e) {
			if (stream) for (const t of stream.getTracks()) t.stop();
			await ctx?.close().catch(() => {});
			if (options.useMic) setAudioSessionType("auto");
			throw e;
		}
	}

	get hasMic(): boolean {
		return this.mic !== null;
	}

	setMonitor(on: boolean) {
		this.mic?.monitorGain.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.02);
	}

	/** トラックの先頭から鳴らして録音を始める。トラックが終わると onEnded が呼ばれる */
	async startRecording(trackGain: number): Promise<void> {
		if (!this.mic) throw new Error("マイクを使う準備ができていません");
		this.stopPreview();
		if (this.ctx.state !== "running") await this.ctx.resume();
		this.chunks = [];
		this.mic.recorder.port.postMessage("start");

		const when = this.ctx.currentTime + START_LEAD_SECONDS;
		this.trackStartFrame = Math.round(when * this.ctx.sampleRate);
		const gain = this.ctx.createGain();
		gain.gain.value = trackGain;
		gain.connect(this.ctx.destination);
		const source = this.ctx.createBufferSource();
		source.buffer = this.track;
		source.connect(gain);
		source.onended = () => {
			if (this.recordingTrackSource === source) this.onEnded?.();
		};
		source.start(when);
		this.recordingTrackSource = source;
		this.previewStartedAt = when;
		this.previewFrom = 0;
	}

	/** 録音を止めて、歌をまとめる */
	async stopRecording(): Promise<RecordedVocal | null> {
		const mic = this.mic;
		if (!mic) return null;
		const source = this.recordingTrackSource;
		this.recordingTrackSource = null;
		try {
			source?.stop();
		} catch {
			// すでに止まっている
		}
		await new Promise<void>((resolve) => {
			this.stopResolver = resolve;
			mic.recorder.port.postMessage("stop");
			// 返事が来なくても固まらないように
			setTimeout(resolve, 1000);
		});

		const joined = joinChunks(this.chunks);
		this.chunks = [];
		if (joined.samples.length === 0) return null;

		const rawPeak = peakLevel(joined.samples);
		const gain = normalizeGain(joined.samples);
		const samples = joined.samples;
		if (gain !== 1) {
			for (let i = 0; i < samples.length; i++) samples[i] *= gain;
		}
		const buffer = this.ctx.createBuffer(1, samples.length, this.ctx.sampleRate);
		buffer.getChannelData(0).set(samples);

		this.vocal = {
			buffer,
			rawOffsetSeconds: vocalStartInMix(joined.startFrame, this.trackStartFrame, this.ctx.sampleRate, 0),
			rawPeak,
			seconds: buffer.duration,
		};
		return this.vocal;
	}

	get isRecording(): boolean {
		return this.recordingTrackSource !== null;
	}

	/** 録音中・再生中なら、トラックの先頭から何秒目か */
	position(): number {
		if (!this.recordingTrackSource && !this.preview) return 0;
		return Math.max(0, this.previewFrom + (this.ctx.currentTime - this.previewStartedAt));
	}

	/** 歌とトラックを重ねて聴く。untilSeconds を渡すとそこで止まる (書き出す範囲を聴くとき) */
	async playPreview(settings: MixSettings, fromSeconds = 0, untilSeconds?: number): Promise<void> {
		this.stopPreview();
		if (this.ctx.state !== "running") await this.ctx.resume();
		const when = this.ctx.currentTime + 0.05;
		const until =
			untilSeconds !== undefined ? Math.min(this.track.duration, untilSeconds) : undefined;
		const nodes = buildMixGraph(
			this.ctx,
			this.ctx.destination,
			this.track,
			this.vocal,
			this.impulse,
			settings,
			when,
			fromSeconds,
			true,
			until,
		);
		const first = nodes.sources[0];
		if (!first) return;
		this.preview = nodes;
		this.previewStartedAt = when;
		this.previewFrom = fromSeconds;
		first.onended = () => {
			if (this.preview === nodes) {
				this.preview = null;
				this.onEnded?.();
			}
		};
	}

	get isPreviewing(): boolean {
		return this.preview !== null;
	}

	/** 再生中に音量・リバーブを変える (遅れ補正は再生し直しで反映する) */
	updatePreview(settings: MixSettings) {
		if (!this.preview) return;
		const t = this.ctx.currentTime;
		this.preview.trackGain.gain.setTargetAtTime(settings.trackGain, t, 0.02);
		this.preview.vocalGain.gain.setTargetAtTime(settings.vocalGain, t, 0.02);
		this.preview.wet.gain.setTargetAtTime(settings.reverb * 0.6, t, 0.02);
	}

	stopPreview() {
		const nodes = this.preview;
		this.preview = null;
		if (!nodes) return;
		for (const s of nodes.sources) {
			try {
				s.stop();
			} catch {
				// すでに止まっている
			}
		}
	}

	/** 波形の表示用。トラックと、ずれ補正を入れた位置の歌、それぞれの区間ごとの大きさ (0〜1) */
	waveform(bins: number, latencyMs: number): { track: Float32Array; vocal: Float32Array | null } {
		const duration = this.track.duration;
		if (!this.trackPeaksCache || this.trackPeaksCache.bins !== bins) {
			const peaks = timelinePeaks(this.track.getChannelData(0), this.track.sampleRate, 0, duration, bins);
			if (this.track.numberOfChannels > 1) {
				const ch1 = timelinePeaks(this.track.getChannelData(1), this.track.sampleRate, 0, duration, bins);
				for (let i = 0; i < bins; i++) peaks[i] = Math.max(peaks[i], ch1[i]);
			}
			this.trackPeaksCache = { bins, peaks };
		}
		const vocal = this.vocal
			? timelinePeaks(
					this.vocal.buffer.getChannelData(0),
					this.vocal.buffer.sampleRate,
					this.vocal.rawOffsetSeconds - latencyMs / 1000,
					duration,
					bins,
				)
			: null;
		return { track: this.trackPeaksCache.peaks, vocal };
	}

	/**
	 * 書き出す波形を作る。kind が "vocal" なら歌だけ、"track" ならトラックだけ (切り出し)。
	 * range の範囲だけを作り、fadeOutSeconds で終わりをフェードアウトする
	 */
	async render(
		settings: MixSettings,
		kind: ExportKind,
		rangeInput: ExportRange,
		fadeOutSeconds: number,
	): Promise<{ channels: Float32Array[]; sampleRate: number }> {
		const sampleRate = this.ctx.sampleRate;
		const range = clampRange(rangeInput, this.track.duration);
		const vocal = kind === "track" ? null : this.vocal;
		const includeTrack = kind !== "vocal";
		const length = Math.max(1, Math.ceil((range.end - range.start) * sampleRate));
		const offline = new OfflineAudioContext(2, length, sampleRate);

		// 書き出しでは、重ねた音が割れないよう最後に軽くリミッターをかける
		const limiter = offline.createDynamicsCompressor();
		limiter.threshold.value = -2;
		limiter.knee.value = 0;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.002;
		limiter.release.value = 0.1;
		limiter.connect(offline.destination);

		// 範囲の頭から鳴らし始める (それより前の歌・トラックは入らない。終わりは長さで切れる)
		buildMixGraph(offline, limiter, this.track, vocal, this.impulse, settings, 0, range.start, includeTrack);
		const rendered = await offline.startRendering();
		const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
		applyFades(channels, sampleRate, EDGE_FADE_SECONDS, Math.max(EDGE_FADE_SECONDS, fadeOutSeconds));
		return { channels, sampleRate };
	}

	async close() {
		this.stopPreview();
		try {
			this.recordingTrackSource?.stop();
		} catch {
			// すでに止まっている
		}
		this.recordingTrackSource = null;
		if (this.mic) {
			this.mic.source.disconnect();
			for (const t of this.mic.stream.getTracks()) t.stop();
		}
		await this.ctx.close().catch(() => {});
		if (this.mic) setAudioSessionType("auto");
	}
}
