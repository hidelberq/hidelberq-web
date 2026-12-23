import { useCallback, useEffect, useRef, useState } from "react";
import { useAudioPlayer } from "../audio-player-context";
import { trackAudioPath } from "./links";
import { playbackTakeId, type PublicTrack } from "./track-card";
import { isVocalRecordingSupported, VocalSession, type MixSettings } from "./vocal-engine";
import {
	buildVocalMixFileName,
	clampLatencyMs,
	formatClock,
	LATENCY_MAX_MS,
	LATENCY_MIN_MS,
} from "./vocal-mix";

type Phase =
	| "closed"
	| "idle"
	| "opening"
	| "ready"
	| "recording"
	| "processing"
	| "recorded";

type ExportedFile = {
	kind: "mix" | "vocal";
	name: string;
	url: string;
	file: File;
};

const DEFAULT_SETTINGS: MixSettings = {
	trackGain: 0.8,
	vocalGain: 1,
	reverb: 0.25,
	latencyMs: 0,
};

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

/**
 * 曲の詳細ページの「この曲で歌を録る」。
 * トラックを流しながらマイクで歌を録り、歌とトラックを重ねて聴いて、1 曲の WAV として書き出す。
 * 録った歌はブラウザの中だけで扱い、サーバーには送らない。
 */
export function VocalStudio({ date, tracks }: { date: string; tracks: PublicTrack[] }) {
	const player = useAudioPlayer();
	const [phase, setPhase] = useState<Phase>("closed");
	const [error, setError] = useState<string | null>(null);
	const [trackIndex, setTrackIndex] = useState(0);
	const [earphones, setEarphones] = useState(true);
	const [monitor, setMonitor] = useState(false);
	const [settings, setSettings] = useState<MixSettings>(DEFAULT_SETTINGS);
	const [estimatedLatency, setEstimatedLatency] = useState(0);
	const [position, setPosition] = useState(0);
	const [duration, setDuration] = useState(0);
	const [previewing, setPreviewing] = useState(false);
	const [quietWarning, setQuietWarning] = useState(false);
	const [exporting, setExporting] = useState<"mix" | "vocal" | null>(null);
	const [exported, setExported] = useState<ExportedFile[]>([]);
	const [supported, setSupported] = useState(true);

	const sessionRef = useRef<VocalSession | null>(null);
	const settingsRef = useRef(settings);
	settingsRef.current = settings;

	const track = tracks[trackIndex] ?? tracks[0];

	useEffect(() => {
		setSupported(isVocalRecordingSupported());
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

	// ページを離れたらマイクを止める
	useEffect(() => {
		return () => {
			void sessionRef.current?.close();
			sessionRef.current = null;
		};
	}, []);

	// 書き出したファイルの URL は、ページを離れたときに片付ける (作り直したときは clearExports で)
	const exportedRef = useRef(exported);
	exportedRef.current = exported;
	useEffect(() => {
		return () => {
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

	const finishRecording = useCallback(async () => {
		const s = sessionRef.current;
		if (!s) return;
		setPhase("processing");
		const vocal = await s.stopRecording();
		if (!vocal) {
			setError("歌が録れませんでした。マイクが使えるか確かめて、もう一度試してください。");
			setPhase("ready");
			return;
		}
		setQuietWarning(vocal.rawPeak < 0.02);
		setPosition(0);
		setPhase("recorded");
	}, []);

	const handleOpen = useCallback(async () => {
		if (!track) return;
		setError(null);
		setPhase("opening");
		// ページ下のプレーヤーで曲が流れていたら止める (二重に鳴らないように)
		if (player.isPlaying) player.toggle();
		try {
			await closeSession();
			const url = trackAudioPath(track.date, track.type, playbackTakeId(track));
			const session = await VocalSession.open(url, { earphones });
			session.setMonitor(monitor);
			sessionRef.current = session;
			setDuration(session.track.duration);
			const latency = clampLatencyMs(session.estimatedLatencyMs);
			setEstimatedLatency(latency);
			setSettings((prev) => ({ ...prev, latencyMs: latency }));
			setPhase("ready");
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
	}, [track, earphones, monitor, player, closeSession]);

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

	const startPreview = useCallback(async (from: number) => {
		const s = sessionRef.current;
		if (!s) return;
		s.onEnded = () => {
			setPreviewing(false);
			setPosition(0);
		};
		await s.playPreview(settingsRef.current, from);
		setPreviewing(true);
	}, []);

	const handlePreviewToggle = useCallback(async () => {
		const s = sessionRef.current;
		if (!s) return;
		if (s.isPreviewing) {
			s.stopPreview();
			setPreviewing(false);
			return;
		}
		await startPreview(position >= duration - 0.5 ? 0 : position);
	}, [startPreview, position, duration]);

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

	const handleMonitor = useCallback((on: boolean) => {
		setMonitor(on);
		sessionRef.current?.setMonitor(on);
	}, []);

	const handleExport = useCallback(
		async (kind: "mix" | "vocal") => {
			const s = sessionRef.current;
			if (!s || !track) return;
			setExporting(kind);
			setError(null);
			try {
				const blob = await s.render(settingsRef.current, kind === "mix");
				const name = buildVocalMixFileName(date, track.title, kind);
				const file = new File([blob], name, { type: "audio/wav" });
				const url = URL.createObjectURL(blob);
				setExported((prev) => {
					const old = prev.find((f) => f.kind === kind);
					if (old) URL.revokeObjectURL(old.url);
					return [...prev.filter((f) => f.kind !== kind), { kind, name, url, file }];
				});
			} catch (e) {
				setError(`書き出せませんでした: ${e instanceof Error ? e.message : String(e)}`);
			} finally {
				setExporting(null);
			}
		},
		[date, track],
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
				この曲で歌を録る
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

	return (
		<div className="rounded-2xl border border-white/10 bg-white/5 p-5 backdrop-blur-sm">
			<div className="mb-4 flex items-center justify-between gap-3">
				<h2 className="flex items-center gap-2 text-base font-bold text-white">
					<MicIcon />
					この曲で歌を録る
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

			{!supported && (
				<p className="mb-4 rounded-xl border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-100">
					このブラウザでは録音できません。iPhone なら Safari、パソコンなら Chrome か Safari の新しいものでお試しください。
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
						トラックを流しながらマイクで歌を録って、ブラウザの中で 1 曲に重ねます。録った歌はこの端末の中だけで扱い、どこにも送りません。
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
						onClick={() => void handleOpen()}
						disabled={busy || !supported}
						className="w-full rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500 px-5 py-3 text-sm font-bold text-white disabled:opacity-50"
					>
						{phase === "opening" ? "準備しています…" : "マイクを使って準備する"}
					</button>
				</div>
			)}

			{(phase === "ready" || phase === "recording" || phase === "processing" || phase === "recorded") && (
				<div className="space-y-5">
					{/* 録音 */}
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
									aria-label={phase === "recorded" ? "録り直す" : "録音を始める"}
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
											: phase === "recorded"
												? "録れました。重ねて聴いてみてください"
												: "赤いボタンでトラックが始まり、録音も始まります"}
								</p>
								<p className="text-xs tabular-nums text-purple-200/60">
									{formatClock(phase === "recording" || phase === "recorded" ? position : 0)} / {formatClock(duration)}
								</p>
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
						{phase !== "recorded" && (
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
						{phase === "recorded" && quietWarning && (
							<p className="text-xs text-amber-200/90">
								歌がとても小さく録れています。マイクが口から離れていないか、別のマイクが選ばれていないか確かめてください。
							</p>
						)}
					</div>

					{/* 重ねて聴く・調整 */}
					{phase === "recorded" && (
						<div className="space-y-4 border-t border-white/10 pt-4">
							<button
								type="button"
								onClick={() => void handlePreviewToggle()}
								disabled={busy}
								className="inline-flex items-center gap-2 rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500 px-5 py-2.5 text-sm font-bold text-white disabled:opacity-50"
							>
								{previewing ? "止める" : "歌とトラックを重ねて聴く"}
							</button>
							{previewing && (
								<div className="h-1.5 rounded-full bg-white/10">
									<div
										className="h-full rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500"
										style={{ width: `${duration ? Math.min(100, (position / duration) * 100) : 0}%` }}
									/>
								</div>
							)}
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
							<Slider
								label="トラックの音量"
								value={settings.trackGain}
								min={0}
								max={1.5}
								step={0.05}
								display={`${Math.round(settings.trackGain * 100)}%`}
								onChange={(v) => updateSettings({ trackGain: v })}
							/>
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

							{/* 書き出し */}
							<div className="space-y-3 border-t border-white/10 pt-4">
								<div className="flex flex-wrap gap-2">
									<button
										type="button"
										onClick={() => void handleExport("mix")}
										disabled={busy}
										className="rounded-full border border-white/15 bg-white/10 px-4 py-2 text-xs font-semibold text-white disabled:opacity-50"
									>
										{exporting === "mix" ? "書き出しています…" : "1 曲にして書き出す"}
									</button>
									<button
										type="button"
										onClick={() => void handleExport("vocal")}
										disabled={busy}
										className="rounded-full border border-white/10 bg-white/5 px-4 py-2 text-xs text-purple-100/80 disabled:opacity-50"
									>
										{exporting === "vocal" ? "書き出しています…" : "歌だけ書き出す"}
									</button>
								</div>
								{exported.map((f) => (
									<div
										key={f.kind}
										className="flex flex-wrap items-center gap-2 rounded-xl border border-white/10 bg-black/20 px-3 py-2"
									>
										<span className="min-w-0 flex-1 truncate text-xs text-purple-100/90">{f.name}</span>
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
									WAV で書き出します (3 分で 30MB ほど)。録った歌はページを閉じると消えます。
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
