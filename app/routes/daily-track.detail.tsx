import { loadTrackDetail } from "../daily-track/detail-data.server";
import { buildDetailMeta, TrackDetailPage, TrackNotFound } from "../daily-track/detail-page";
import type { Route } from "./+types/daily-track.detail";

/**
 * その日の曲のページ /daily-track/:date
 * その日に使っている曲 (/debug で切り替えられる) と、同じ日のほかの曲 (テイク) へのリンクを出す。
 * 1 曲を指し続けたい共有には /daily-track/:date/take/:takeId を使う。
 */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	return loadTrackDetail(context.cloudflare.env, request, params.date, null);
}

export function headers() {
	// 共有カードを読みに来るクローラーのために少しだけキャッシュする (曲は /debug で切り替えられるので短め)
	return { "Cache-Control": "public, max-age=300" };
}

export function meta({ data }: Route.MetaArgs) {
	return buildDetailMeta(data);
}

export default function DailyTrackDetailRoute({ loaderData }: Route.ComponentProps) {
	return <TrackDetailPage data={loaderData} />;
}

export function ErrorBoundary() {
	return <TrackNotFound />;
}
