import { Link } from "react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { useAudioPlayer, type AudioTrack } from "../audio-player-context";
import {
	formatTrackDuration,
	recordPagePath,
	sharePagePath,
	trackDownloadPath,
	trackPagePath,
} from "./links";

// 公開ページに出してよい項目だけ (日記の中身は持たせない)
export type PublicTrack = Omit<AudioTrack, "takeId"> & {
	id: number;
	/** テイク (1 曲) の ID。わかればテイクのページを共有する */
	takeId: number | null;
	/** その日に使っている曲か (false なら同じ日の別テイク) */
	isActive: boolean;
	/** ほかのメンバーの #beat から作った曲なら、その人の @名前 */
	requestedBy?: string | null;
};

/** 再生・ダウンロードでテイクを指定するか。使っている曲は日付の URL のまま (ほかのページのプレイリストと揃える) */
export function playbackTakeId(track: PublicTrack): number | null {
	return track.isActive ? null : track.takeId;
}

/** 曲の詳細ページの URL を共有する。共有シートが無い環境ではクリップボードにコピーする */
function ShareButton({ track }: { track: PublicTrack }) {
	const [copied, setCopied] = useState(false);
	const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

	useEffect(() => {
		return () => {
			if (timerRef.current) clearTimeout(timerRef.current);
		};
	}, []);

	const handleShare = useCallback(async () => {
		const url = new URL(sharePagePath(track), window.location.origin).toString();
		const title = track.title || "Daily Hiphop Track";
		// PWA (ホーム画面から開いたとき) はアドレスバーが無いので、共有シートを優先する
		if (typeof navigator.share === "function") {
			try {
				await navigator.share({ title, url });
				return;
			} catch (e) {
				// 共有シートを閉じただけならコピーしない
				if (e instanceof DOMException && e.name === "AbortError") return;
			}
		}
		try {
			await navigator.clipboard.writeText(url);
			setCopied(true);
			if (timerRef.current) clearTimeout(timerRef.current);
			timerRef.current = setTimeout(() => setCopied(false), 2000);
		} catch {
			window.prompt("この URL をコピーしてください", url);
		}
	}, [track]);

	return (
		<button
			type="button"
			onClick={handleShare}
			className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-purple-100/80 transition-colors hover:border-fuchsia-400/40 hover:text-white"
		>
			<svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<path d="M4 12v7a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7" />
				<polyline points="16 6 12 2 8 6" />
				<line x1="12" y1="2" x2="12" y2="15" />
			</svg>
			{copied ? "リンクをコピーしました" : "共有"}
		</button>
	);
}

function DownloadLink({ track }: { track: PublicTrack }) {
	return (
		<a
			href={trackDownloadPath(track.date, track.type, playbackTakeId(track))}
			download
			className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-purple-100/80 transition-colors hover:border-cyan-400/40 hover:text-white"
		>
			<svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
				<polyline points="7 10 12 15 17 10" />
				<line x1="12" y1="15" x2="12" y2="3" />
			</svg>
			ダウンロード
		</a>
	);
}

function RecordLink({ track }: { track: PublicTrack }) {
	return (
		<Link
			to={recordPagePath(track)}
			prefetch="intent"
			className="inline-flex items-center gap-1.5 rounded-full border border-white/10 bg-white/5 px-3 py-1.5 text-xs text-purple-100/80 transition-colors hover:border-rose-400/40 hover:text-white"
		>
			<svg className="h-3.5 w-3.5" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
				<rect x="9" y="2" width="6" height="12" rx="3" />
				<path d="M19 10v1a7 7 0 0 1-14 0v-1" />
				<line x1="12" y1="18" x2="12" y2="22" />
			</svg>
			この曲で歌を録る
		</Link>
	);
}

export function TrackCard({
	track,
	linkToDetail = true,
	large = false,
	otherTakeCount = 0,
}: {
	track: PublicTrack;
	/** タイトルを曲の詳細ページへのリンクにする (詳細ページ自身では外す) */
	linkToDetail?: boolean;
	large?: boolean;
	/** 同じ日のほかの曲 (テイク) の数。あれば日付のページへのリンクを出す */
	otherTakeCount?: number;
}) {
	const player = useAudioPlayer();
	const isRap = track.type === "rap";

	// このトラックが現在グローバルプレイヤーで再生中か判定
	const currentTrack = player.tracks[player.currentIndex];
	const takeForPlayback = playbackTakeId(track);
	const isCurrentTrack =
		currentTrack?.date === track.date &&
		currentTrack?.type === track.type &&
		(currentTrack?.takeId ?? null) === takeForPlayback;
	const isPlaying = isCurrentTrack && player.isPlaying;
	const progress = isCurrentTrack ? player.progress : 0;
	const currentTime = isCurrentTrack ? player.currentTime : 0;
	const audioDuration = isCurrentTrack
		? player.duration || track.duration || 0
		: track.duration || 0;

	const togglePlay = () => {
		if (isCurrentTrack) {
			player.toggle();
		} else {
			// グローバルプレイヤーでこのトラックを再生
			player.playTrack({
				date: track.date,
				type: track.type,
				title: track.title,
				style: track.style,
				duration: track.duration,
				source: track.source,
				takeId: takeForPlayback,
			});
		}
	};

	const handleSeek = (e: React.MouseEvent<HTMLDivElement>) => {
		if (!isCurrentTrack || !player.duration) return;
		const rect = e.currentTarget.getBoundingClientRect();
		const x = e.clientX - rect.left;
		player.seekTo(x / rect.width);
	};

	const title = track.title || "Untitled Track";

	return (
		<div className={`rounded-2xl bg-white/5 backdrop-blur-sm border overflow-hidden transition-all hover:border-white/20 ${isCurrentTrack ? "border-fuchsia-500/40" : "border-white/10"}`}>
			{/* ヘッダー */}
			<div className="px-5 pt-4 pb-2">
				<div className="flex items-center justify-between mb-1">
					<div className="flex items-center gap-2">
						<span className="text-xs text-fuchsia-400/80 font-medium">
							{track.date}
						</span>
						<span className={`text-[10px] px-2 py-0.5 rounded-full font-medium ${
							isRap
								? "bg-cyan-500/20 text-cyan-300 border border-cyan-500/30"
								: "bg-fuchsia-500/20 text-fuchsia-300 border border-fuchsia-500/30"
						}`}>
							{isRap ? "Rap" : "Instrumental"}
						</span>
						{!track.isActive && (
							<span className="text-[10px] px-2 py-0.5 rounded-full border border-white/15 text-purple-200/70">
								別テイク
							</span>
						)}
					</div>
					<span className="text-[10px] uppercase tracking-wider text-purple-300/50 bg-purple-500/10 px-2 py-0.5 rounded">
						{sourceLabel(track)}
					</span>
				</div>
				{linkToDetail ? (
					<h3 className={`${large ? "text-2xl" : "text-lg"} font-bold text-white truncate`}>
						<Link to={sharePagePath(track)} className="hover:text-fuchsia-200 transition-colors" prefetch="intent">
							{title}
						</Link>
					</h3>
				) : (
					<h2 className={`${large ? "text-2xl" : "text-lg"} font-bold text-white break-words`}>
						{title}
					</h2>
				)}
				{track.style && (
					<p className={`text-xs text-purple-200/50 mt-0.5 ${large ? "" : "truncate"}`}>
						{track.style}
					</p>
				)}
			</div>

			{/* プレイヤー */}
			<div className="px-5 py-3">
				<div className="flex items-center gap-3">
					<button
						type="button"
						onClick={togglePlay}
						aria-label={isPlaying ? "一時停止" : "再生"}
						className={`flex-shrink-0 ${large ? "w-14 h-14" : "w-10 h-10"} rounded-full flex items-center justify-center transition-transform hover:scale-105 active:scale-95 ${
							isRap
								? "bg-gradient-to-br from-cyan-500 to-blue-500"
								: "bg-gradient-to-br from-fuchsia-500 to-cyan-500"
						}`}
					>
						{isPlaying ? (
							<svg className="w-4 h-4 text-white" viewBox="0 0 24 24" fill="currentColor">
								<rect x="6" y="4" width="4" height="16" />
								<rect x="14" y="4" width="4" height="16" />
							</svg>
						) : (
							<svg className="w-4 h-4 text-white ml-0.5" viewBox="0 0 24 24" fill="currentColor">
								<polygon points="5,3 19,12 5,21" />
							</svg>
						)}
					</button>

					<div className="flex-1 min-w-0">
						<div
							className="h-1.5 rounded-full bg-white/10 cursor-pointer group"
							onClick={handleSeek}
						>
							<div
								className="h-full rounded-full bg-gradient-to-r from-fuchsia-500 to-cyan-500 transition-all"
								style={{ width: `${progress}%` }}
							/>
						</div>
						<div className="flex justify-between mt-1">
							<span className="text-[10px] text-purple-300/40">
								{formatTrackDuration(Math.round(currentTime))}
							</span>
							<span className="text-[10px] text-purple-300/40">
								{formatTrackDuration(Math.round(audioDuration))}
							</span>
						</div>
					</div>
				</div>
			</div>

			{/* 共有・ダウンロード */}
			<div className="flex flex-wrap items-center gap-2 px-5 pb-4">
				<ShareButton track={track} />
				<DownloadLink track={track} />
				{/* 一覧からは、曲のページの「この曲で歌を録る」を開いた状態で飛ぶ (詳細ページでは下にあるので出さない) */}
				{linkToDetail && <RecordLink track={track} />}
				{otherTakeCount > 0 && (
					<Link
						to={trackPagePath(track.date)}
						prefetch="intent"
						className="ml-auto text-xs text-purple-300/60 hover:text-purple-200"
					>
						この日はほかに {otherTakeCount} 曲 &rarr;
					</Link>
				)}
			</div>
		</div>
	);
}

/** 曲のもとになったもの (日記・天気・リクエストなど) の表示 */
function sourceLabel(track: PublicTrack): string {
	switch (track.source) {
		case "diary":
			return "from diary";
		case "weather":
			return "from weather";
		case "request":
			return track.requestedBy ? `request by @${track.requestedBy}` : "request";
		default:
			return "manual";
	}
}
