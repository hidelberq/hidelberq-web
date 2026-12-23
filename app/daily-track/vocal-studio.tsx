import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useAudioPlayer } from "../audio-player-context";
import { trackAudioPath } from "./links";
import { playbackTakeId, type PublicTrack } from "./track-card";
import {
	encodeAudio,
	isAudioEditingSupported,
	isVocalRecordingSupported,
	VocalSession,
	type MixSettings,
} from "./vocal-engine";
import {
	buildVocalMixFileName,
	clampLatencyMs,
	clampRange,
	formatClock,
	isWholeRange,
	LATENCY_MAX_MS,
	LATENCY_MIN_MS,
	type ExportFormat,
	type ExportKind,
	type ExportRange,
} from "./vocal-mix";
import { formatPrecise, WaveformRange } from "./waveform-range";

type Phase = "closed" | "idle" | "opening" | "ready" | "recording" | "processing" | "editing";

type ExportedFile = {
	kind: ExportKind;
	name: string;
	url: string;
	file: File;
	sizeMb: number;
};

const DEFAULT_SETTINGS: MixSettings = {
	trackGain: 0.8,
	vocalGain: 1,
	reverb: 0.25,
	latencyMs: 0,
};

/** 波形の本数 (画面の幅に合わせて伸び縮みする) */
const WAVE_BINS = 240;
/** 「終わりをフェードアウト」の長さ (秒) */
const FADE_OUT_SECONDS = 2;

/** 録音中に画面が消えて止まらないように (対応しているブラウザだけ) */
function useWakeLock(active: boolean) {
	useEffect(() => {
		if (!active) return;
		const nav = navigator as Navigator & {
			wakeLock?: { request: (type: "screen") => Promise<{ release: () => Promise<void> }> };
		};
		let lock: { release: () => Promise<void> } | null = null;
		let cancelled = false;
		nav.wakeLock
			?.request("screen")
			.then((l) => {
				if (cancelled) void l.release();
				else lock = l;
			})
			.catch(() => {});
		return () => {
			cancelled = true;
			void lock?.release().catch(() => {});
		};
	}, [active]);
}

function Slider({
	label,
	value,
	min,
	max,
	step,
	display,
	onChange,
	hint,
}: {
	label: string;
	value: number;
	min: number;
	max: number;
	step: number;
	display: string;
	onChange: (v: number) => void;
	hint?: string;
}) {
	return (
		<label className="block">
			<span className="flex items-center justify-between text-xs text-purple-100/80">
				<span>{label}</span>
				<span className="tabular-nums text-purple-200/70">{display}</span>
			</span>
			<input
				type="range"
				min={min}
				max={max}
				step={step}
				value={value}
				onChange={(e) => onChange(Number(e.target.value))}
				className="mt-1 w-full accent-fuchsia-500"
			/>
			{hint && <span className="block text-[11px] text-purple-300/50">{hint}</span>}
		</label>
	);
}

/** 秒を入れる欄 (0.1 秒きざみ) */
function SecondsInput({
	label,
	value,
	onCommit,
}: {
	label: string;
	value: number;
	onCommit: (seconds: number) => void;
}) {
	const [text, setText] = useState(value.toFixed(1));
	useEffect(() => {
		setText(value.toFixed(1));
	}, [value]);
	return (
		<label className="flex items-center gap-1.5 text-xs text-purple-100/80">
			<span>{label}</span>
			<input
				type="number"
				inputMode="decimal"
				step={0.1}
				min={0}
				value={text}
				onChange={(e) => setText(e.target.value)}
				onBlur={() => {
					const n = Number(text);
					if (Number.isFinite(n)) onCommit(n);
					else setText(value.toFixed(1));
				}}
				onKeyDown={(e) => {
					if (e.key === "Enter") (e.target as HTMLInputElement).blur();
				}}
				className="w-20 rounded-lg border border-white/10 bg-black/30 px-2 py-1 text-right tabular-nums text-white"
			/>
			<span className="text-purple-300/60">秒 ({formatPrecise(value)})</span>
		</label>
	);
}

/**
 * 曲の詳細ページの「この曲で歌を録る」。
 * トラックを流しながらマイクで歌を録り、歌とトラックを重ねて聴いて、選んだ範囲を mp3 / WAV で書き出す。
 * マイクを使わずに、トラックを切り出して書き出すだけもできる。
 * 録った歌はブラウザの中だけで扱い、サーバーには送らない。
 */
export function VocalStudio({ date, tracks }: { date: string; tracks: PublicTrack[] }) {
	const player = useAudioPlayer();
	const [phase, setPhase] = useState<Phase>("closed");
	const [error, setError] = useState<string | null>(null);
	const [trackIndex, setTrackIndex] = useState(0);
	const [earphones, setEarphones] = useState(true);
	const [monitor, setMonitor] = useState(false);
	const [hasMic, setHasMic] = useState(false);
	const [hasVocal, setHasVocal] = useState(false);
	const [settings, setSettings] = useState<MixSettings>(DEFAULT_SETTINGS);
	const [estimatedLatency, setEstimatedLatency] = useState(0);
	const [position, setPosition] = useState(0);
	const [duration, setDuration] = useState(0);
	const [previewing, setPreviewing] = useState(false);
	const [quietWarning, setQuietWarning] = useState(false);
	const [range, setRange] = useState<ExportRange>({ start: 0, end: 0 });
	const [format, setFormat] = useState<ExportFormat>("mp3");
	const [fadeOut, setFadeOut] = useState(false);
	const [exporting, setExporting] = useState<{ kind: ExportKind; progress: number } | null>(null);
	const [exported, setExported] = useState<ExportedFile[]>([]);
	const [recordSupported, setRecordSupported] = useState(true);
	const [editSupported, setEditSupported] = useState(true);
	const [waveVersion, setWaveVersion] = useState(0);

	const sessionRef = useRef<VocalSession | null>(null);
	const settingsRef = useRef(settings);
	settingsRef.current = settings;
	const rangeRef = useRef(range);
	rangeRef.current = range;

	const track = tracks[trackIndex] ?? tracks[0];

	useEffect(() => {
		setRecordSupported(isVocalRecordingSupported());
		setEditSupported(isAudioEditingSupported());
	}, []);

	const clearExports = useCallback(() => {
		setExported((prev) => {
			for (const f of prev) URL.revokeObjectURL(f.url);
			return [];
		});
	}, []);

	const closeSession = useCallback(async () => {
		const s = sessionRef.current;
		sessionRef.current = null;
		if (s) await s.close();
	}, []);

	// ページを離れたらマイクを止め、書き出したファイルの URL を片付ける
	const exportedRef = useRef(exported);
	exportedRef.current = exported;
	useEffect(() => {
		return () => {
			void sessionRef.current?.close();
			sessionRef.current = null;
			for (const f of exportedRef.current) URL.revokeObjectURL(f.url);
		};
	}, []);

	const recording = phase === "recording";
	useWakeLock(recording);

	// 録音中・再生中の経過時間
	useEffect(() => {
		if (!recording && !previewing) return;
		let raf = 0;
		const tick = () => {
			const s = sessionRef.current;
			if (s) setPosition(s.position());
			raf = requestAnimationFrame(tick);
		};
		raf = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(raf);
	}, [recording, previewing]);

	// 波形 (ずれ補正を動かすと歌の位置も動く)
	const wave = useMemo(() => {
		const s = sessionRef.current;
		if (!s || phase !== "editing") return null;
		return s.waveform(WAVE_BINS, settings.latencyMs);
		// waveVersion は録り直したときに描き直すため
	}, [phase, settings.latencyMs, waveVersion]);

	const finishRecording = useCallback(async () => {
		const s = sessionRef.current;
		if (!s) return;
		setPhase("processing");
		const vocal = await s.stopRecording();
		if (!vocal) {
			setError("歌が録れませんでした。マイクが使えるか確かめて、もう一度試してください。");
			setPhase(s.vocal ? "editing" : "ready");
			return;
		}
		setQuietWarning(vocal.rawPeak < 0.02);
		setHasVocal(true);
		setPosition(0);
		setWaveVersion((v) => v + 1);
		setPhase("editing");
	}, []);

	const handleOpen = useCallback(
		async (useMic: boolean) => {
			if (!track) return;
			setError(null);
			setPhase("opening");
			// ページ下のプレーヤーで曲が流れていたら止める (二重に鳴らないように)
			if (player.isPlaying) player.toggle();
			// 前のセッションは待たずに片付ける (マイクを使わないときは、この押した流れのうちに音の準備を始めたいので)
			void closeSession();
			try {
				const url = trackAudioPath(track.date, track.type, playbackTakeId(track));
				const session = await VocalSession.open(url, { earphones, useMic });
				session.setMonitor(monitor);
				sessionRef.current = session;
				setHasMic(session.hasMic);
				setHasVocal(false);
				setDuration(session.track.duration);
				setRange({ start: 0, end: session.track.duration });
				const latency = clampLatencyMs(session.estimatedLatencyMs);
				setEstimatedLatency(latency);
				setSettings((prev) => ({ ...prev, latencyMs: latency }));
				setWaveVersion((v) => v + 1);
				setPhase(useMic ? "ready" : "editing");
			} catch (e) {
				const name = e instanceof DOMException ? e.name : "";
				if (name === "NotAllowedError" || name === "SecurityError") {
					setError(
						"マイクを使う許可がありません。ブラウザ (iPhone は「設定」→ Safari →「マイク」) でこのサイトのマイクを許可してから、もう一度押してください。",
					);
				} else if (name === "NotFoundError") {
					setError("マイクが見つかりませんでした。");
				} else {
					setError(`準備できませんでした: ${e instanceof Error ? e.message : String(e)}`);
				}
				setPhase("idle");
			}
		},
		[track, earphones, monitor, player, closeSession],
	);

	const handleRecord = useCallback(async () => {
		const s = sessionRef.current;
		if (!s) return;
		setError(null);
		setPreviewing(false);
		setQuietWarning(false);
		clearExports();
		s.onEnded = () => {
			void finishRecording();
		};
		await s.startRecording(settingsRef.current.trackGain);
		setPosition(0);
		setPhase("recording");
	}, [clearExports, finishRecording]);

	const startPreview = useCallback(async (from: number, until?: number) => {
		const s = sessionRef.current;
		if (!s) return;
		s.onEnded = () => {
			setPreviewing(false);
		};
		await s.playPreview(settingsRef.current, from, until);
		setPreviewing(s.isPreviewing);
	}, []);

	const stopPreview = useCallback(() => {
		sessionRef.current?.stopPreview();
		setPreviewing(false);
	}, []);

	const handlePreviewToggle = useCallback(async () => {
		const s = sessionRef.current;
		if (!s) return;
		if (s.isPreviewing) {
			stopPreview();
			return;
		}
		await startPreview(position >= duration - 0.5 ? 0 : position);
	}, [startPreview, stopPreview, position, duration]);

	const handlePlayRange = useCallback(async () => {
		const r = rangeRef.current;
		setPosition(r.start);
		await startPreview(r.start, r.end);
	}, [startPreview]);

	const updateSettings = useCallback(
		(patch: Partial<MixSettings>) => {
			const next = { ...settingsRef.current, ...patch };
			settingsRef.current = next;
			setSettings(next);
			clearExports();
			const s = sessionRef.current;
			if (!s?.isPreviewing) return;
			if (patch.latencyMs !== undefined) {
				// ずれの補正は、今の位置から鳴らし直して反映する
				void startPreview(s.position());
			} else {
				s.updatePreview(next);
			}
		},
		[clearExports, startPreview],
	);

	const updateRange = useCallback(
		(next: ExportRange) => {
			setRange(clampRange(next, duration));
			clearExports();
		},
		[duration, clearExports],
	);

	const handleMonitor = useCallback((on: boolean) => {
		setMonitor(on);
		sessionRef.current?.setMonitor(on);
	}, []);

	const handleExport = useCallback(
		async (kind: ExportKind) => {
			const s = sessionRef.current;
			if (!s || !track) return;
			stopPreview();
			setExporting({ kind, progress: 0 });
			setError(null);
			try {
				const r = clampRange(rangeRef.current, s.track.duration);
				const { channels, sampleRate } = await s.render(
					settingsRef.current,
					kind,
					r,
					fadeOut ? FADE_OUT_SECONDS : 0,
				);
				const blob = await encodeAudio(channels, sampleRate, format, (p) =>
					setExporting({ kind, progress: p }),
				);
				const name = buildVocalMixFileName(
					date,
					track.title,
					kind,
					format,
					isWholeRange(r, s.track.duration) ? null : r,
				);
				const file = new File([blob], name, { type: blob.type });
				const url = URL.createObjectURL(blob);
				setExported((prev) => {
					const old = prev.find((f) => f.kind === kind);
					if (old) URL.revokeObjectURL(old.url);
					return [
						...prev.filter((f) => f.kind !== kind),
						{ kind, name, url, file, sizeMb: blob.size / 1024 / 1024 },
					];
				});
			} catch (e) {
				setError(`書き出せませんでした: ${e instanceof Error ? e.message : String(e)}`);
			} finally {
				setExporting(null);
			}
		},
		[date, track, format, fadeOut, stopPreview],
	);

	const handleShare = useCallback(async (f: ExportedFile) => {
		try {
			await navigator.share({ files: [f.file], title: f.name });
		} catch (e) {
			if (e instanceof DOMException && e.name === "AbortError") return;
			setError("共有できませんでした。「保存」から保存してください。");
		}
	}, []);

	const handleClose = useCallback(async () => {
		await closeSession();
		clearExports();
		setPreviewing(false);
		setHasVocal(false);
		setPhase("closed");
	}, [closeSession, clearExports]);

	if (!track) return null;

	if (phase === "closed") {
		return (
			<button
				type="button"
				onClick={() => setPhase("idle")}
				className="inline-flex w-full items-center justify-center gap-2 rounded-2xl border border-white/10 bg-white/5 px-5 py-4 text-sm font-semibold text-purple-100 transition-colors hover:border-fuchsia-400/40 hover:text-white"
			>
				<MicIcon />
				この曲で歌を録る・切り出す
			</button>
		);
	}

	const canShareFiles =
		typeof navigator !== "undefined" &&
		typeof navigator.canShare === "function" &&
		exported.length > 0 &&
		navigator.canShare({ files: [exported[0].file] });

	const busy = phase === "opening" || phase === "processing" || exporting !== null;
	const latencyHint =
		estimatedLatency > 0
			? `ブラウザの見立ては ${estimatedLatency}ms。Bluetooth イヤホンなら 150〜300ms ほど足すと合いやすいです。`
			: "Bluetooth イヤホンなら 150〜300ms ほどにすると合いやすいです。";
	const showRecorder = hasMic && (phase === "ready" || phase === "recording" || phase === "processing" || phase === "editing");
	const rangeSeconds = range.end - range.start;

	return (
		<div className="rounded-2xl border border-white/10 bg-white/5 p-5 backdrop-blur-sm">
			<div className="mb-4 flex items-center justify-between gap-3">
				<h2 className="flex items-center gap-2 text-base font-bold text-white">
					<MicIcon />
					{hasMic || phase === "idle" || phase === "opening" ? "この曲で歌を録る" : "この曲を切り出す"}
				</h2>
				<button
					type="button"
					onClick={() => void handleClose()}
					disabled={phase === "recording"}
					className="text-xs text-purple-300/60 hover:text-purple-200 disabled:opacity-40"
				>
					閉じる
				</button>
			</div>

			{!editSupported && (
				<p className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
					このブラウザでは使えません。iPhone なら Safari、パソコンなら Chrome か Safari の新しいものでお試しください。
				</p>
			)}

			{error && (
				<p className="mb-4 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-100">
					{error}
				</p>
			)}

			{(phase === "idle" || phase === "opening") && (
				<div className="space-y-4 text-sm text-purple-100/80">
					<p>
						トラックを流しながらマイクで歌を録って、ブラウザの中で 1 曲に重ねます。好きな範囲だけを mp3 で書き出せるので、そのまま SNS などに上げられます。録った歌はこの端末の中だけで扱い、どこにも送りません。
					</p>
					{tracks.length > 1 && (
						<div className="flex flex-wrap gap-2">
							{tracks.map((t, i) => (
								<button
									type="button"
									key={`${t.type}-${t.takeId ?? t.id}`}
									onClick={() => setTrackIndex(i)}
									className={`rounded-full border px-3 py-1 text-xs ${
										i === trackIndex
											? "border-fuchsia-400/60 bg-fuchsia-500/20 text-white"
											: "border-white/10 text-purple-200/70"
									}`}
								>
									{t.type === "rap" ? "Rap" : "Instrumental"}
								</button>
							))}
						</div>
					)}
					<label className="flex items-start gap-2 text-xs">
						<input
							type="checkbox"
							checked={earphones}
							onChange={(e) => setEarphones(e.target.checked)}
							className="mt-0.5 accent-fuchsia-500"
						/>
						<span>
							イヤホンで聴きながら歌う (おすすめ)
							<span className="block text-[11px] text-purple-300/50">
								外すと、スピーカーの音が歌に混ざりにくいようエコー除去を入れます。そのぶん声がこもり、iPhone ではトラックの音が小さくなることがあります。
							</span>
						</span>
					</label>
					<button
						type="button"
						onClick={() => void handleOpen(true)}
						disabled={busy || !recordSupported}
						className="w-full rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500 px-5 py-3 text-sm font-bold text-white disabled:opacity-50"
					>
						{phase === "opening" ? "準備しています…" : "マイクを使って準備する"}
					</button>
					<button
						type="button"
						onClick={() => void handleOpen(false)}
						disabled={busy || !editSupported}
						className="w-full rounded-full border border-white/15 bg-white/5 px-5 py-2.5 text-xs text-purple-100/90 disabled:opacity-50"
					>
						録らずに、曲を切り出して書き出すだけ
					</button>
				</div>
			)}

			{(phase === "ready" || phase === "recording" || phase === "processing" || phase === "editing") && (
				<div className="space-y-5">
					{/* 録音 */}
					{showRecorder && (
						<div className="space-y-3">
							<div className="flex items-center gap-3">
								{phase === "recording" ? (
									<button
										type="button"
										onClick={() => void finishRecording()}
										className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-rose-500 text-white"
										aria-label="録音を止める"
									>
										<span className="h-5 w-5 rounded-sm bg-white" />
									</button>
								) : (
									<button
										type="button"
										onClick={() => void handleRecord()}
										disabled={busy}
										className="flex h-14 w-14 flex-shrink-0 items-center justify-center rounded-full bg-rose-500 text-white disabled:opacity-50"
										aria-label={hasVocal ? "録り直す" : "録音を始める"}
									>
										<span className="h-5 w-5 rounded-full bg-white" />
									</button>
								)}
								<div className="min-w-0 flex-1">
									<p className="text-sm font-semibold text-white">
										{phase === "recording"
											? "録音中"
											: phase === "processing"
												? "歌をまとめています…"
												: hasVocal
													? "録れました。赤いボタンで録り直せます"
													: "赤いボタンでトラックが始まり、録音も始まります"}
									</p>
									{phase === "recording" && (
										<p className="text-xs tabular-nums text-purple-200/60">
											{formatClock(position)} / {formatClock(duration)}
										</p>
									)}
								</div>
							</div>
							{phase === "recording" && (
								<div className="h-1.5 rounded-full bg-white/10">
									<div
										className="h-full rounded-full bg-rose-400"
										style={{ width: `${duration ? Math.min(100, (position / duration) * 100) : 0}%` }}
									/>
								</div>
							)}
							{phase !== "editing" && (
								<label className="flex items-center gap-2 text-xs text-purple-100/80">
									<input
										type="checkbox"
										checked={monitor}
										onChange={(e) => handleMonitor(e.target.checked)}
										className="accent-fuchsia-500"
									/>
									自分の声もイヤホンで聴く (少し遅れて聞こえることがあります)
								</label>
							)}
							{phase === "editing" && quietWarning && (
								<p className="text-xs text-amber-200/90">
									歌がとても小さく録れています。マイクが口から離れていないか、別のマイクが選ばれていないか確かめてください。
								</p>
							)}
						</div>
					)}

					{/* 波形で範囲を決める・重ねて聴く・調整・書き出し */}
					{phase === "editing" && wave && (
						<div className={`space-y-4 ${showRecorder ? "border-t border-white/10 pt-4" : ""}`}>
							<div className="space-y-2">
								<p className="text-xs text-purple-100/80">
									書き出す範囲: 波形の左右のつまみをドラッグして決めます
									{hasVocal && <span className="text-cyan-300/80"> (水色が歌)</span>}
								</p>
								<WaveformRange
									trackPeaks={wave.track}
									vocalPeaks={wave.vocal}
									duration={duration}
									range={range}
									onChange={updateRange}
									playhead={previewing ? position : null}
								/>
								<div className="flex flex-wrap items-center gap-x-4 gap-y-2">
									<SecondsInput
										label="開始"
										value={range.start}
										onCommit={(v) => updateRange({ start: v, end: range.end })}
									/>
									<SecondsInput
										label="終了"
										value={range.end}
										onCommit={(v) => updateRange({ start: range.start, end: v })}
									/>
									<span className="text-xs tabular-nums text-purple-300/60">
										長さ {formatPrecise(rangeSeconds)}
									</span>
									{!isWholeRange(range, duration) && (
										<button
											type="button"
											onClick={() => updateRange({ start: 0, end: duration })}
											className="text-xs text-fuchsia-300/80 hover:text-fuchsia-200"
										>
											全体に戻す
										</button>
									)}
								</div>
							</div>

							<div className="flex flex-wrap items-center gap-2">
								<button
									type="button"
									onClick={() => void (previewing ? stopPreview() : handlePlayRange())}
									disabled={busy}
									className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
								>
									{previewing ? "止める" : hasVocal ? "選んだ範囲を重ねて聴く" : "選んだ範囲を聴く"}
								</button>
								{hasVocal && !previewing && (
									<button
										type="button"
										onClick={() => void handlePreviewToggle()}
										disabled={busy}
										className="rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs text-purple-100/80 disabled:opacity-50"
									>
										頭から聴く
									</button>
								)}
								{previewing && (
									<span className="text-xs tabular-nums text-purple-200/60">
										{formatClock(position)} / {formatClock(duration)}
									</span>
								)}
							</div>

							{hasVocal && (
								<Slider
									label="歌のずれ補正 (歌を前に戻す)"
									value={settings.latencyMs}
									min={LATENCY_MIN_MS}
									max={LATENCY_MAX_MS}
									step={5}
									display={`${settings.latencyMs}ms`}
									onChange={(v) => updateSettings({ latencyMs: clampLatencyMs(v) })}
									hint={`歌がビートより遅れて聞こえたら右へ。${latencyHint}`}
								/>
							)}
							<Slider
								label="トラックの音量"
								value={settings.trackGain}
								min={0}
								max={1.5}
								step={0.05}
								display={`${Math.round(settings.trackGain * 100)}%`}
								onChange={(v) => updateSettings({ trackGain: v })}
							/>
							{hasVocal && (
								<>
									<Slider
										label="歌の音量"
										value={settings.vocalGain}
										min={0}
										max={2}
										step={0.05}
										display={`${Math.round(settings.vocalGain * 100)}%`}
										onChange={(v) => updateSettings({ vocalGain: v })}
									/>
									<Slider
										label="リバーブ (響き)"
										value={settings.reverb}
										min={0}
										max={1}
										step={0.05}
										display={`${Math.round(settings.reverb * 100)}%`}
										onChange={(v) => updateSettings({ reverb: v })}
									/>
								</>
							)}

							{/* 書き出し */}
							<div className="space-y-3 border-t border-white/10 pt-4">
								<div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-xs text-purple-100/80">
									<span>形式</span>
									{(["mp3", "wav"] as const).map((f) => (
										<label key={f} className="flex items-center gap-1.5">
											<input
												type="radio"
												name="vocal-export-format"
												checked={format === f}
												onChange={() => {
													setFormat(f);
													clearExports();
												}}
												className="accent-fuchsia-500"
											/>
											{f === "mp3" ? "mp3 (192kbps・おすすめ)" : "WAV (無圧縮)"}
										</label>
									))}
								</div>
								<label className="flex items-center gap-2 text-xs text-purple-100/80">
									<input
										type="checkbox"
										checked={fadeOut}
										onChange={(e) => {
											setFadeOut(e.target.checked);
											clearExports();
										}}
										className="accent-fuchsia-500"
									/>
									終わりを {FADE_OUT_SECONDS} 秒でフェードアウトする
								</label>
								<div className="flex flex-wrap gap-2">
									{(hasVocal ? (["mix", "vocal"] as const) : (["track"] as const)).map((kind) => (
										<button
											key={kind}
											type="button"
											onClick={() => void handleExport(kind)}
											disabled={busy}
											className={
												kind === "vocal"
													? "rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs text-purple-100/80 disabled:opacity-50"
													: "rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
											}
										>
											{exporting?.kind === kind
												? `書き出しています… ${Math.round(exporting.progress * 100)}%`
												: kind === "mix"
													? "1 曲にして書き出す"
													: kind === "vocal"
														? "歌だけ書き出す"
														: "切り出して書き出す"}
										</button>
									))}
								</div>
								{exported.map((f) => (
									<div
										key={f.kind}
										className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2"
									>
										<span className="min-w-0 flex-1 truncate text-xs text-purple-100/90">
											{f.name}
											<span className="ml-2 text-purple-300/50">{f.sizeMb.toFixed(1)}MB</span>
										</span>
										<a
											href={f.url}
											download={f.name}
											className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-purple-100/80 hover:text-white"
										>
											保存
										</a>
										{canShareFiles && (
											<button
												type="button"
												onClick={() => void handleShare(f)}
												className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs text-purple-100/80 hover:text-white"
											>
												共有・ファイルに保存
											</button>
										)}
									</div>
								))}
								<p className="text-[11px] text-purple-300/50">
									mp3 は 3 分で 4MB ほど、WAV は 30MB ほどです。mp3 は書き出しに 10 秒ほどかかることがあります。
									{hasMic && " 録った歌はページを閉じると消えます。"}
								</p>
							</div>
						</div>
					)}
				</div>
			)}
		</div>
	);
}

function MicIcon() {
	return (
		<svg className="h-4 w-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
			<rect x="9" y="2" width="6" height="12" rx="3" />
			<path d="M19 10v1a7 7 0 0 1-14 0v-1" />
			<line x1="12" y1="18" x2="12" y2="22" />
		</svg>
	);
}
