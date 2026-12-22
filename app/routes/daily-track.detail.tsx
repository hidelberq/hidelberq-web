import { Link, data, type MetaDescriptor } from "react-router";
import { drizzle } from "drizzle-orm/d1";
import { asc, desc, eq, gt, lt } from "drizzle-orm";
import { hiphopTracks } from "../db/schema";
import { useAudioPlayer } from "../audio-player-context";
import { TrackCard } from "../daily-track/track-card";
import {
	audioMimeType,
	buildShareDescription,
	heroImagePath,
	isValidTrackDate,
	trackAudioPath,
	trackEmbedPath,
	trackPagePath,
} from "../daily-track/links";
import type { Route } from "./+types/daily-track.detail";

/**
 * 曲ごとの詳細ページ /daily-track/:date
 * 共有したときにカード (タイトル・その日のヒーロー画像・曲調) と、対応するサービスではプレーヤーが出るよう
 * Open Graph と X (Twitter) の player カードを出す。日記の中身は読み出さない。
 */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const { date } = params;
	if (!isValidTrackDate(date)) {
		throw data("Not Found", { status: 404 });
	}

	const env = context.cloudflare.env;
	const db = drizzle(env.DB);

	const [rows, newer, older, hero] = await Promise.all([
		db
			.select({
				id: hiphopTracks.id,
				date: hiphopTracks.date,
				type: hiphopTracks.type,
				title: hiphopTracks.title,
				style: hiphopTracks.style,
				duration: hiphopTracks.duration,
				source: hiphopTracks.source,
				r2Key: hiphopTracks.r2Key,
			})
			.from(hiphopTracks)
			.where(eq(hiphopTracks.date, date)),
		db
			.select({ date: hiphopTracks.date, title: hiphopTracks.title })
			.from(hiphopTracks)
			.where(gt(hiphopTracks.date, date))
			.orderBy(asc(hiphopTracks.date))
			.limit(1),
		db
			.select({ date: hiphopTracks.date, title: hiphopTracks.title })
			.from(hiphopTracks)
			.where(lt(hiphopTracks.date, date))
			.orderBy(desc(hiphopTracks.date))
			.limit(1),
		env.HERO_BUCKET.head(`hero/${date}.png`),
	]);

	if (rows.length === 0) {
		throw data("Not Found", { status: 404 });
	}

	// インストを先に、ラップを後に並べる
	rows.sort((a, b) => (a.type === b.type ? 0 : a.type === "instrumental" ? -1 : 1));
	const main = rows[0];

	return {
		origin: new URL(request.url).origin,
		date,
		tracks: rows.map(({ r2Key: _r2Key, ...t }) => t),
		main: {
			type: main.type,
			title: main.title,
			style: main.style,
			duration: main.duration,
			mimeType: audioMimeType(main.r2Key),
		},
		hasHeroImage: hero !== null,
		newer: newer[0] ?? null,
		older: older[0] ?? null,
	};
}

export function headers() {
	// 共有カードを読みに来るクローラーのために少しだけキャッシュする (曲は /debug で切り替えられるので短め)
	return { "Cache-Control": "public, max-age=300" };
}

export function meta({ data: d }: Route.MetaArgs) {
	if (!d) {
		return [{ title: "曲が見つかりません - Daily Hiphop Track" }];
	}
	const { origin, date, main } = d;
	const title = main.title || "Untitled Track";
	const pageUrl = `${origin}${trackPagePath(date)}`;
	const audioUrl = `${origin}${trackAudioPath(date, main.type)}`;
	const imageUrl = d.hasHeroImage
		? `${origin}${heroImagePath(date)}`
		: `${origin}/icon-512.png`;
	const description = buildShareDescription({
		date,
		style: main.style,
		duration: main.duration,
	});

	const tags: MetaDescriptor[] = [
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
		{ property: "og:audio:type", content: d.main.mimeType },
		...(main.duration
			? [{ property: "music:duration", content: String(main.duration) }]
			: []),
		// X (Twitter) の player カード。対応するクライアントでは埋め込みプレーヤーで再生できる
		{ name: "twitter:card", content: "player" },
		{ name: "twitter:title", content: title },
		{ name: "twitter:description", content: description },
		{ name: "twitter:image", content: imageUrl },
		{
			name: "twitter:player",
			content: `${origin}${trackEmbedPath(date, main.type === "rap" ? "rap" : "instrumental")}`,
		},
		{ name: "twitter:player:width", content: "480" },
		{ name: "twitter:player:height", content: "120" },
		{ name: "twitter:player:stream", content: audioUrl },
		{ name: "twitter:player:stream:content_type", content: d.main.mimeType },
	];
	return tags;
}

export default function DailyTrackDetailPage({ loaderData }: Route.ComponentProps) {
	const { date, tracks, hasHeroImage, newer, older } = loaderData;
	const { tracks: playerTracks } = useAudioPlayer();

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
							<TrackCard key={track.id} track={track} linkToDetail={false} large />
						))}
					</div>
				</section>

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

export function ErrorBoundary() {
	return (
		<main className="min-h-dvh flex flex-col items-center justify-center gap-4 bg-gradient-to-br from-violet-950 via-fuchsia-950 to-indigo-950 px-4 text-center">
			<p className="text-purple-100/80">この日の曲は見つかりませんでした。</p>
			<Link to="/daily-track" className="text-sm text-fuchsia-300 hover:text-fuchsia-200">
				&larr; Daily Hiphop Track の一覧へ
			</Link>
		</main>
	);
}
