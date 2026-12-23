/**
 * 「歌を録る」の音まわり (ブラウザ専用)。トラックを鳴らしながらマイクを録り、歌とトラックを重ねて聴き、WAV に書き出す。
 *
 * - トラックと歌は同じ AudioContext の時計で扱う。トラックを鳴らし始めるフレームと、
 *   AudioWorklet が録った各断片のフレームがわかるので、サンプル単位で位置を揃えられる
 * - イヤホンに音が届く遅れ・マイクの遅れは、ブラウザが教えてくれる値を初期値にし、つまみで直せるようにする
 * - 書き出しは OfflineAudioContext で、聴いたときと同じつなぎ方 (音量・リバーブ) で作る
 *
 * サーバーには何も送らない。録った歌はこのページを開いているあいだだけブラウザの中にある。
 */

import {
	encodeWav,
	joinChunks,
	makeReverbImpulse,
	normalizeGain,
	peakLevel,
	vocalStartInMix,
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

/** トラックを鳴らし始めるまでの余裕 (秒)。この間に録音を始めておく */
const START_LEAD_SECONDS = 0.3;
/** 書き出しの最後に残すリバーブの余韻 (秒) */
const TAIL_SECONDS = 1.5;

type MixNodes = {
	trackGain: GainNode;
	vocalGain: GainNode;
	dry: GainNode;
	wet: GainNode;
	sources: AudioBufferSourceNode[];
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

export function isVocalRecordingSupported(): boolean {
	if (typeof window === "undefined") return false;
	return (
		typeof navigator !== "undefined" &&
		!!navigator.mediaDevices?.getUserMedia &&
		typeof AudioContext !== "undefined" &&
		typeof AudioWorkletNode !== "undefined" &&
		typeof OfflineAudioContext !== "undefined"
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

	if (fromSeconds < track.duration) {
		const trackSource = ctx.createBufferSource();
		trackSource.buffer = track;
		trackSource.connect(trackGain);
		trackSource.start(when, fromSeconds);
		sources.push(trackSource);
	}

	if (vocal) {
		const vocalSource = ctx.createBufferSource();
		vocalSource.buffer = vocal.buffer;
		vocalSource.connect(vocalGain);
		// 歌がトラックの何秒目から始まるか (マイナスなら歌の頭を切って鳴らす)
		const pos = vocal.rawOffsetSeconds - settings.latencyMs / 1000;
		const offsetInVocal = fromSeconds - pos;
		if (offsetInVocal < 0) {
			vocalSource.start(when - offsetInVocal);
			sources.push(vocalSource);
		} else if (offsetInVocal < vocal.buffer.duration) {
			vocalSource.start(when, offsetInVocal);
			sources.push(vocalSource);
		}
	}

	return { trackGain, vocalGain, dry, wet, sources };
}

export class VocalSession {
	readonly ctx: AudioContext;
	readonly track: AudioBuffer;
	private readonly stream: MediaStream;
	private readonly micSource: MediaStreamAudioSourceNode;
	private readonly recorder: AudioWorkletNode;
	private readonly monitorGain: GainNode;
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

	vocal: RecordedVocal | null = null;
	/** トラックが最後まで鳴り終わったとき (録音中・重ねて聴いているとき) */
	onEnded: (() => void) | null = null;

	private constructor(args: {
		ctx: AudioContext;
		track: AudioBuffer;
		stream: MediaStream;
		micSource: MediaStreamAudioSourceNode;
		recorder: AudioWorkletNode;
		monitorGain: GainNode;
		impulse: AudioBuffer;
		estimatedLatencyMs: number;
	}) {
		this.ctx = args.ctx;
		this.track = args.track;
		this.stream = args.stream;
		this.micSource = args.micSource;
		this.recorder = args.recorder;
		this.monitorGain = args.monitorGain;
		this.impulse = args.impulse;
		this.estimatedLatencyMs = args.estimatedLatencyMs;

		this.recorder.port.onmessage = (event: MessageEvent) => {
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

	/**
	 * マイクの許可をもらい、トラックを読み込む。ボタンを押したときに呼ぶ。
	 * iPhone の Safari では、マイクを使っている間は音を鳴らしてよいので、マイクの許可をもらってから AudioContext を作る。
	 */
	static async open(trackUrl: string, options: { earphones: boolean }): Promise<VocalSession> {
		// iPhone の Safari (16.4 以降) は、録音しながら鳴らすことを先に伝えておくと、消音スイッチで音が消えない
		setAudioSessionType("play-and-record");
		// イヤホンで歌うなら、エコー除去・ノイズ除去・自動音量は切る (声がこもったり途切れたりしないように)。
		// スピーカーで鳴らすならエコー除去を入れて、トラックが歌に混ざりにくくする
		let stream: MediaStream;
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

		let ctx: AudioContext | null = null;
		try {
			ctx = new AudioContext({ latencyHint: "interactive" });
			if (ctx.state !== "running") await ctx.resume().catch(() => {});

			const [track] = await Promise.all([
				fetch(trackUrl)
					.then((res) => {
						if (!res.ok) throw new Error(`トラックを読み込めませんでした (${res.status})`);
						return res.arrayBuffer();
					})
					.then((data) => (ctx as AudioContext).decodeAudioData(data)),
				ctx.audioWorklet.addModule("/vocal-recorder-worklet.js"),
			]);

			const micSource = ctx.createMediaStreamSource(stream);
			const recorder = new AudioWorkletNode(ctx, "vocal-recorder", {
				numberOfInputs: 1,
				numberOfOutputs: 1,
				outputChannelCount: [1],
			});
			micSource.connect(recorder);
			// 出力をつながないと process が呼ばれないブラウザがあるので、音を出さずにつなぐ
			const silent = ctx.createGain();
			silent.gain.value = 0;
			recorder.connect(silent);
			silent.connect(ctx.destination);

			// 自分の声をイヤホンで聴く (既定は切る。遅れて聞こえて歌いにくいことがあるため)
			const monitorGain = ctx.createGain();
			monitorGain.gain.value = 0;
			micSource.connect(monitorGain);
			monitorGain.connect(ctx.destination);

			const [left, right] = makeReverbImpulse(ctx.sampleRate);
			const impulse = ctx.createBuffer(2, left.length, ctx.sampleRate);
			impulse.getChannelData(0).set(left);
			impulse.getChannelData(1).set(right);

			// latency は Chrome などが返す (型定義には無いので読み替える)
			const inputLatency = (
				stream.getAudioTracks()[0]?.getSettings() as (MediaTrackSettings & { latency?: number }) | undefined
			)?.latency;
			const outputLatency = (ctx as AudioContext & { outputLatency?: number }).outputLatency;
			const estimatedSeconds =
				(ctx.baseLatency || 0) +
				(typeof outputLatency === "number" ? outputLatency : 0) +
				(typeof inputLatency === "number" ? inputLatency : 0);

			return new VocalSession({
				ctx,
				track,
				stream,
				micSource,
				recorder,
				monitorGain,
				impulse,
				estimatedLatencyMs: Math.round(estimatedSeconds * 1000),
			});
		} catch (e) {
			for (const t of stream.getTracks()) t.stop();
			await ctx?.close().catch(() => {});
			setAudioSessionType("auto");
			throw e;
		}
	}

	setMonitor(on: boolean) {
		this.monitorGain.gain.setTargetAtTime(on ? 0.9 : 0, this.ctx.currentTime, 0.02);
	}

	/** トラックの先頭から鳴らして録音を始める。トラックが終わると onEnded が呼ばれる */
	async startRecording(trackGain: number): Promise<void> {
		this.stopPreview();
		if (this.ctx.state !== "running") await this.ctx.resume();
		this.chunks = [];
		this.recorder.port.postMessage("start");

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
		const source = this.recordingTrackSource;
		this.recordingTrackSource = null;
		try {
			source?.stop();
		} catch {
			// すでに止まっている
		}
		await new Promise<void>((resolve) => {
			this.stopResolver = resolve;
			this.recorder.port.postMessage("stop");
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

	/** 歌とトラックを重ねて聴く */
	async playPreview(settings: MixSettings, fromSeconds = 0): Promise<void> {
		this.stopPreview();
		if (this.ctx.state !== "running") await this.ctx.resume();
		const when = this.ctx.currentTime + 0.05;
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
		);
		this.preview = nodes;
		this.previewStartedAt = when;
		this.previewFrom = fromSeconds;
		const last = nodes.sources[0];
		if (last) {
			last.onended = () => {
				if (this.preview === nodes) {
					this.preview = null;
					this.onEnded?.();
				}
			};
		}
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

	/** 書き出す。includeTrack が false なら歌だけ */
	async render(settings: MixSettings, includeTrack: boolean): Promise<Blob> {
		const sampleRate = this.ctx.sampleRate;
		const vocal = this.vocal;
		const vocalEnd = vocal
			? vocal.rawOffsetSeconds - settings.latencyMs / 1000 + vocal.buffer.duration
			: 0;
		const seconds = includeTrack
			? this.track.duration + TAIL_SECONDS
			: Math.max(0.5, Math.min(vocalEnd, this.track.duration) + TAIL_SECONDS);
		const offline = new OfflineAudioContext(2, Math.ceil(seconds * sampleRate), sampleRate);

		// 書き出しでは、重ねた音が割れないよう最後に軽くリミッターをかける
		const limiter = offline.createDynamicsCompressor();
		limiter.threshold.value = -2;
		limiter.knee.value = 0;
		limiter.ratio.value = 20;
		limiter.attack.value = 0.002;
		limiter.release.value = 0.1;
		limiter.connect(offline.destination);

		buildMixGraph(offline, limiter, this.track, vocal, this.impulse, settings, 0, 0, includeTrack);
		const rendered = await offline.startRendering();
		const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
		return new Blob([encodeWav(channels, sampleRate)], { type: "audio/wav" });
	}

	async close() {
		this.stopPreview();
		try {
			this.recordingTrackSource?.stop();
		} catch {
			// すでに止まっている
		}
		this.recordingTrackSource = null;
		this.micSource.disconnect();
		for (const t of this.stream.getTracks()) t.stop();
		await this.ctx.close().catch(() => {});
		setAudioSessionType("auto");
	}
}
