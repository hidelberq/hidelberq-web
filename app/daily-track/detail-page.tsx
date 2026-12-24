import { Link, useSearchParams, type MetaDescriptor } from "react-router";
import { useAudioPlayer } from "../audio-player-context";
import { TrackCard } from "./track-card";
import { VocalStudio } from "./vocal-studio";
import {
	buildShareDescription,
	formatTrackDuration,
	heroImagePath,
	takePagePath,
	trackAudioPath,
	trackEmbedPath,
	trackPagePath,
} from "./links";
import type { TrackDetailData } from "./detail-data.server";

/**
 * 共有したときにカード (タイトル・その日のヒーロー画像・曲調) と、対応するサービスではプレーヤーが出るよう
 * Open Graph と X (Twitter) の player カードを出す。日記の中身は入れない。
 */
export function buildDetailMeta(d: TrackDetailData | undefined): MetaDescriptor[] {
	if (!d) {
		return [{ title: "曲が見つかりません - Daily Hiphop Track" }];
	}
	const { origin, date, main } = d;
	const title = main.title || "Untitled Track";
	const pageUrl = `${origin}${d.pagePath}`;
	const audioUrl = `${origin}${trackAudioPath(date, main.type, main.audioTakeId)}`;
	const imageUrl = d.hasHeroImage
		? `${origin}${heroImagePath(date)}`
		: `${origin}/icon-512.png`;
	const description = buildShareDescription({
		date,
		style: main.style,
		duration: main.duration,
	});
	const embedUrl = `${origin}${trackEmbedPath(date, main.type === "rap" ? "rap" : "instrumental", main.audioTakeId)}`;

	return [
		{ title: `${title} - Daily Hiphop Track - hidelberq` },
		{ name: "description", content: description },
		{ tagName: "link", rel: "canonical", href: pageUrl },
		// Open Graph (Slack・Discord・LINE・Facebook などのリンクプレビュー)
		{ property: "og:type", content: "music.song" },
		{ property: "og:site_name", content: "hidelberq" },
		{ property: "og:title", content: title },
		{ property: "og:description", content: description },
		{ property: "og:url", content: pageUrl },
		{ property: "og:image", content: imageUrl },
		{ property: "og:image:alt", content: `${date} のヒーロー画像` },
		{ property: "og:audio", content: audioUrl },
		{ property: "og:audio:secure_url", content: audioUrl },
		{ property: "og:audio:type", content: main.mimeType },
		...(main.duration
			? [{ property: "music:duration", content: String(main.duration) }]
			: []),
		// X (Twitter) の player カード。対応するクライアントでは埋め込みプレーヤーで再生できる
		{ name: "twitter:card", content: "player" },
		{ name: "twitter:title", content: title },
		{ name: "twitter:description", content: description },
		{ name: "twitter:image", content: imageUrl },
		{ name: "twitter:player", content: embedUrl },
		{ name: "twitter:player:width", content: "480" },
		{ name: "twitter:player:height", content: "120" },
		{ name: "twitter:player:stream", content: audioUrl },
		{ name: "twitter:player:stream:content_type", content: main.mimeType },
	];
}

export function TrackDetailPage({ data }: { data: TrackDetailData }) {
	const { date, tracks, otherTakes, hasHeroImage, newer, older, isTakePage } = data;
	const { tracks: playerTracks } = useAudioPlayer();
	// 一覧の「この曲で歌を録る」から来たとき (?record=1)
	const [searchParams] = useSearchParams();
	const openRecorder = searchParams.get("record") === "1";

	return (
		<div className="min-h-dvh bg-gradient-to-br from-violet-950 via-fuchsia-950 to-indigo-950">
			<div className="fixed inset-0 overflow-hidden pointer-events-none">
				<div className="absolute -top-40 -left-40 w-96 h-96 bg-purple-500/20 rounded-full blur-3xl" />
				<div className="absolute top-1/4 -right-20 w-80 h-80 bg-fuchsia-500/20 rounded-full blur-3xl" />
				<div className="absolute bottom-1/4 left-1/4 w-72 h-72 bg-cyan-500/15 rounded-full blur-3xl" />
			</div>

			<div className="relative flex flex-col items-center px-4 py-16">
				<section className="w-full max-w-2xl pt-8 mb-8">
					<Link
						to="/daily-track"
						className="inline-block mb-6 text-sm text-fuchsia-300 hover:text-fuchsia-200 transition-colors"
					>
						&larr; Daily Hiphop Track
					</Link>
					{hasHeroImage && (
						<img
							src={heroImagePath(date)}
							alt={`${date} のヒーロー画像`}
							className="w-full aspect-video object-cover rounded-2xl border border-white/10 mb-6"
						/>
					)}
					<div className="space-y-4">
						{tracks.map((track) => (
							<TrackCard
								key={`${track.type}-${track.takeId ?? track.id}`}
								track={track}
								linkToDetail={false}
								large
							/>
						))}
					</div>
					{/* トラックを流しながら歌を録って、ブラウザの中で 1 曲にする */}
					<div className="mt-4">
						<VocalStudio
							key={date + (tracks[0]?.takeId ?? "")}
							date={date}
							tracks={tracks}
							autoOpen={openRecorder}
						/>
					</div>
				</section>

				{/* 同じ日のほかの曲 (テイク) */}
				{otherTakes.length > 0 && (
					<section className="w-full max-w-2xl mb-8">
						<h2 className="mb-3 text-sm font-semibold text-purple-100/80">
							{date} のほかの曲
						</h2>
						<ul className="space-y-2">
							{otherTakes.map((take) => (
								<li key={take.takeId}>
									<Link
										to={takePagePath(date, take.takeId)}
										prefetch="intent"
										className="flex items-center justify-between gap-3 rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-sm hover:border-white/20"
									>
										<span className="min-w-0 truncate text-purple-100/90">
											{take.title || "Untitled Track"}
											{take.requestedBy && (
												<span className="ml-2 text-[11px] text-purple-300/60">@{take.requestedBy}</span>
											)}
										</span>
										<span className="flex flex-shrink-0 items-center gap-2 text-[11px] text-purple-300/60">
											{take.isActive && (
												<span className="rounded-full border border-fuchsia-500/30 bg-fuchsia-500/20 px-2 py-0.5 text-fuchsia-300">
													この日の曲
												</span>
											)}
											{formatTrackDuration(take.duration)}
										</span>
									</Link>
								</li>
							))}
						</ul>
						{isTakePage && (
							<Link
								to={trackPagePath(date)}
								className="mt-3 inline-block text-xs text-fuchsia-300/80 hover:text-fuchsia-200"
							>
								{date} の曲のページへ &rarr;
							</Link>
						)}
					</section>
				)}

				{/* 前後の日の曲 */}
				<nav className="w-full max-w-2xl grid grid-cols-2 gap-3 text-sm">
					<div>
						{older && (
							<Link
								to={trackPagePath(older.date)}
								prefetch="intent"
								className="block rounded-xl border border-white/10 bg-white/5 px-4 py-3 hover:border-white/20"
							>
								<span className="block text-[11px] text-purple-300/50">&larr; {older.date}</span>
								<span className="block truncate text-purple-100/80">{older.title || "Untitled Track"}</span>
							</Link>
						)}
					</div>
					<div>
						{newer && (
							<Link
								to={trackPagePath(newer.date)}
								prefetch="intent"
								className="block rounded-xl border border-white/10 bg-white/5 px-4 py-3 text-right hover:border-white/20"
							>
								<span className="block text-[11px] text-purple-300/50">{newer.date} &rarr;</span>
								<span className="block truncate text-purple-100/80">{newer.title || "Untitled Track"}</span>
							</Link>
						)}
					</div>
				</nav>

				<footer className={`text-center text-sm text-purple-300/40 mt-16 ${playerTracks.length > 0 ? "pb-16" : ""}`}>
					Powered by Suno AI &times; Gemini
				</footer>
			</div>
		</div>
	);
}

export function TrackNotFound() {
	return (
		<main className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-gradient-to-br from-violet-950 via-fuchsia-950 to-indigo-950 px-4 text-center">
			<p className="text-purple-100/80">この曲は見つかりませんでした。</p>
			<Link to="/daily-track" className="text-sm text-fuchsia-300 hover:text-fuchsia-200">
				&larr; Daily Hiphop Track の一覧へ
			</Link>
		</main>
	);
}
