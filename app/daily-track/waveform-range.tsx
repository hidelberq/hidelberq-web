import { useCallback, useEffect, useRef } from "react";
import { clampRange, MIN_RANGE_SECONDS, type ExportRange } from "./vocal-mix";

/** 0.1 秒まで出す「m:ss.s」 */
export function formatPrecise(seconds: number): string {
	const total = Math.max(0, seconds);
	const m = Math.floor(total / 60);
	const s = total - m * 60;
	return `${m}:${s.toFixed(1).padStart(4, "0")}`;
}

/**
 * 書き出す範囲を波形の上で決める。左右のつまみをドラッグする (キーボードなら矢印キーで 0.1 秒、Shift で 1 秒)。
 * トラックの波形は紫、歌はシアンで重ねて描く。
 */
export function WaveformRange({
	trackPeaks,
	vocalPeaks,
	duration,
	range,
	onChange,
	playhead,
}: {
	trackPeaks: Float32Array;
	vocalPeaks: Float32Array | null;
	duration: number;
	range: ExportRange;
	onChange: (range: ExportRange) => void;
	/** 再生中の位置 (秒)。止まっていれば null */
	playhead: number | null;
}) {
	const canvasRef = useRef<HTMLCanvasElement>(null);
	const containerRef = useRef<HTMLDivElement>(null);
	const dragRef = useRef<"start" | "end" | null>(null);
	const rangeRef = useRef(range);
	rangeRef.current = range;

	// 波形を描く
	useEffect(() => {
		const canvas = canvasRef.current;
		const container = containerRef.current;
		if (!canvas || !container) return;
		const draw = () => {
			const width = container.clientWidth;
			const height = container.clientHeight;
			const dpr = window.devicePixelRatio || 1;
			canvas.width = Math.round(width * dpr);
			canvas.height = Math.round(height * dpr);
			canvas.style.width = `${width}px`;
			canvas.style.height = `${height}px`;
			const g = canvas.getContext("2d");
			if (!g) return;
			g.setTransform(dpr, 0, 0, dpr, 0, 0);
			g.clearRect(0, 0, width, height);
			const bins = trackPeaks.length;
			if (bins === 0 || duration <= 0) return;
			const barWidth = width / bins;
			const mid = height / 2;
			const startX = (range.start / duration) * width;
			const endX = (range.end / duration) * width;
			for (let i = 0; i < bins; i++) {
				const x = i * barWidth;
				const inRange = x + barWidth >= startX && x <= endX;
				const th = Math.max(1, trackPeaks[i] * (height * 0.9));
				g.fillStyle = inRange ? "rgba(232, 121, 249, 0.55)" : "rgba(232, 121, 249, 0.15)";
				g.fillRect(x, mid - th / 2, Math.max(1, barWidth - 1), th);
				if (vocalPeaks) {
					const vh = vocalPeaks[i] * (height * 0.9);
					if (vh > 0.5) {
						g.fillStyle = inRange ? "rgba(103, 232, 249, 0.85)" : "rgba(103, 232, 249, 0.2)";
						g.fillRect(x, mid - vh / 2, Math.max(1, barWidth - 1), vh);
					}
				}
			}
		};
		draw();
		const observer = new ResizeObserver(draw);
		observer.observe(container);
		return () => observer.disconnect();
	}, [trackPeaks, vocalPeaks, duration, range]);

	const secondsAt = useCallback(
		(clientX: number) => {
			const el = containerRef.current;
			if (!el) return 0;
			const rect = el.getBoundingClientRect();
			const ratio = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
			return ratio * duration;
		},
		[duration],
	);

	const moveHandle = useCallback(
		(which: "start" | "end", seconds: number) => {
			const r = rangeRef.current;
			const next =
				which === "start"
					? { start: Math.min(seconds, r.end - MIN_RANGE_SECONDS), end: r.end }
					: { start: r.start, end: Math.max(seconds, r.start + MIN_RANGE_SECONDS) };
			onChange(clampRange(next, duration));
		},
		[duration, onChange],
	);

	const handlePointerDown = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			const t = secondsAt(e.clientX);
			const r = rangeRef.current;
			// 近いほうのつまみをつかむ
			const which = Math.abs(t - r.start) <= Math.abs(t - r.end) ? "start" : "end";
			dragRef.current = which;
			e.currentTarget.setPointerCapture(e.pointerId);
			moveHandle(which, t);
		},
		[secondsAt, moveHandle],
	);

	const handlePointerMove = useCallback(
		(e: React.PointerEvent<HTMLDivElement>) => {
			if (!dragRef.current) return;
			moveHandle(dragRef.current, secondsAt(e.clientX));
		},
		[secondsAt, moveHandle],
	);

	const handlePointerUp = useCallback((e: React.PointerEvent<HTMLDivElement>) => {
		dragRef.current = null;
		if (e.currentTarget.hasPointerCapture(e.pointerId)) {
			e.currentTarget.releasePointerCapture(e.pointerId);
		}
	}, []);

	const handleKey = useCallback(
		(which: "start" | "end") => (e: React.KeyboardEvent<HTMLDivElement>) => {
			const step = e.shiftKey ? 1 : 0.1;
			const current = which === "start" ? rangeRef.current.start : rangeRef.current.end;
			if (e.key === "ArrowLeft" || e.key === "ArrowDown") {
				e.preventDefault();
				moveHandle(which, current - step);
			} else if (e.key === "ArrowRight" || e.key === "ArrowUp") {
				e.preventDefault();
				moveHandle(which, current + step);
			}
		},
		[moveHandle],
	);

	const pct = (s: number) => `${duration > 0 ? (s / duration) * 100 : 0}%`;

	return (
		<div
			ref={containerRef}
			className="relative h-24 w-full touch-none select-none rounded-xl border border-white/10 bg-black/30"
			onPointerDown={handlePointerDown}
			onPointerMove={handlePointerMove}
			onPointerUp={handlePointerUp}
			onPointerCancel={handlePointerUp}
		>
			<canvas ref={canvasRef} className="absolute inset-0" aria-hidden="true" />
			{/* 選んだ範囲の枠 */}
			<div
				className="pointer-events-none absolute inset-y-0 border-y-2 border-fuchsia-400/40 bg-fuchsia-400/5"
				style={{ left: pct(range.start), width: pct(range.end - range.start) }}
			/>
			{(["start", "end"] as const).map((which) => {
				const value = which === "start" ? range.start : range.end;
				return (
					<div
						key={which}
						role="slider"
						tabIndex={0}
						aria-label={which === "start" ? "書き出しの始まり" : "書き出しの終わり"}
						aria-valuemin={0}
						aria-valuemax={Math.round(duration * 10) / 10}
						aria-valuenow={Math.round(value * 10) / 10}
						aria-valuetext={formatPrecise(value)}
						onKeyDown={handleKey(which)}
						className="absolute inset-y-0 -ml-3 flex w-6 cursor-ew-resize justify-center outline-none focus-visible:[&>span]:bg-white"
						style={{ left: pct(value) }}
					>
						<span className="h-full w-1 rounded-full bg-fuchsia-400 shadow-[0_0_6px_rgba(232,121,249,0.8)]" />
						<span className="absolute top-1/2 h-6 w-3 -translate-y-1/2 rounded-sm bg-fuchsia-400" />
					</div>
				);
			})}
			{playhead !== null && (
				<div
					className="pointer-events-none absolute inset-y-0 w-0.5 bg-white/80"
					style={{ left: pct(playhead) }}
				/>
			)}
		</div>
	);
}
