import { Link } from "react-router";
import { drizzle } from "drizzle-orm/d1";
import { desc } from "drizzle-orm";
import { hiphopTracks } from "../db/schema";
import { useAudioPlayer } from "../audio-player-context";
import { TrackCard } from "../daily-track/track-card";
import type { Route } from "./+types/daily-track";
import { useEffect } from "react";

const PAGE_DESCRIPTION = "毎朝、昨日の日記からAIがHiphopインストゥルメンタルを自動生成";

export function meta({ data }: Route.MetaArgs) {
	const origin = data?.origin ?? "https://hidelberq.com";
	return [
		{ title: "Daily Hiphop Track - hidelberq" },
		{
			name: "description",
			content: "hidelberq - AI生成の日替わりHiphopトラック",
		},
		{ property: "og:type", content: "website" },
		{ property: "og:site_name", content: "hidelberq" },
		{ property: "og:title", content: "Daily Hiphop Track - hidelberq" },
		{ property: "og:description", content: PAGE_DESCRIPTION },
		{ property: "og:url", content: `${origin}/daily-track` },
		{ property: "og:image", content: `${origin}/icon-512.png` },
		{ name: "twitter:card", content: "summary" },
	];
}

export async function loader({ request, context }: Route.LoaderArgs) {
	const db = drizzle(context.cloudflare.env.DB);

	// 公開ページなので日記の中身 (diaryContent) やプロンプトは読み出さない
	const tracks = await db
		.select({
			id: hiphopTracks.id,
			date: hiphopTracks.date,
			type: hiphopTracks.type,
			title: hiphopTracks.title,
			style: hiphopTracks.style,
			duration: hiphopTracks.duration,
			source: hiphopTracks.source,
		})
		.from(hiphopTracks)
		.orderBy(desc(hiphopTracks.date))
		.limit(60);

	return { tracks, origin: new URL(request.url).origin };
}

export default function DailyTrackPage({ loaderData }: Route.ComponentProps) {
	const { tracks } = loaderData;
	const { setPlaylist, tracks: playerTracks } = useAudioPlayer();

	// このページのトラックリストでプレイリストを更新
	useEffect(() => {
		if (tracks.length > 0) {
			setPlaylist(
				tracks.map((t) => ({
					date: t.date,
					type: t.type,
					title: t.title,
					style: t.style,
					duration: t.duration,
					source: t.source,
				})),
			);
		}
	}, [tracks, setPlaylist]);

	return (
		<div className="min-h-dvh bg-gradient-to-br from-violet-950 via-fuchsia-950 to-indigo-950">
			{/* 装飾 */}
			<div className="fixed inset-0 overflow-hidden pointer-events-none">
				<div className="absolute -top-40 -left-40 w-96 h-96 bg-purple-500/20 rounded-full blur-3xl" />
				<div className="absolute top-1/4 -right-20 w-80 h-80 bg-fuchsia-500/20 rounded-full blur-3xl" />
				<div className="absolute bottom-1/4 left-1/4 w-72 h-72 bg-cyan-500/15 rounded-full blur-3xl" />
			</div>

			<div className="relative flex flex-col items-center px-4 py-16">
				{/* ヘッダー */}
				<section className="text-center mb-12 pt-8 w-full max-w-2xl">
					<Link
						to="/"
						className="inline-block mb-4 text-sm text-fuchsia-300 hover:text-fuchsia-200 transition-colors"
					>
						&larr; Back to Home
					</Link>
					<div className="inline-block mb-4 px-4 py-1.5 rounded-full bg-gradient-to-r from-fuchsia-500/20 to-cyan-500/20 border border-fuchsia-500/30 text-sm text-fuchsia-300">
						AI-Generated Daily Beats
					</div>
					<h1 className="text-4xl sm:text-5xl font-bold tracking-tight mb-3 bg-gradient-to-r from-white via-fuchsia-200 to-cyan-200 bg-clip-text text-transparent">
						Daily Hiphop Track
					</h1>
					<p className="text-purple-200/60 max-w-md mx-auto">
						{PAGE_DESCRIPTION}
					</p>
				</section>

				{/* トラック一覧 */}
				<section className="w-full max-w-2xl space-y-4">
					{tracks.length === 0 ? (
						<div className="text-center py-12 text-purple-200/50">
							まだトラックがありません
						</div>
					) : (
						tracks.map((track) => (
							<TrackCard key={track.id} track={track} />
						))
					)}
				</section>

				{/* フッター */}
				<footer className={`text-center text-sm text-purple-300/40 mt-16 ${playerTracks.length > 0 ? "pb-16" : ""}`}>
					Powered by Suno AI &times; Gemini
				</footer>
			</div>
		</div>
	);
}
