import { data as response } from "react-router";
import { loadTrackDetail } from "../daily-track/detail-data.server";
import { buildDetailMeta, TrackDetailPage, TrackNotFound } from "../daily-track/detail-page";
import { parseTakeId } from "../daily-track/links";
import type { Route } from "./+types/daily-track.take";

/**
 * テイク (1 曲) ごとのページ /daily-track/:date/take/:takeId
 * 同じ日に何曲あっても、使う曲を切り替えても、この URL は同じ曲を指す (共有ボタンはこの URL を使う)。
 */
export async function loader({ params, request, context }: Route.LoaderArgs) {
	const takeId = parseTakeId(params.takeId);
	if (takeId === null) {
		throw response("Not Found", { status: 404 });
	}
	return loadTrackDetail(context.cloudflare.env, request, params.date, takeId);
}

export function headers() {
	return { "Cache-Control": "public, max-age=300" };
}

export function meta({ data }: Route.MetaArgs) {
	return buildDetailMeta(data);
}

export default function DailyTrackTakeRoute({ loaderData }: Route.ComponentProps) {
	return <TrackDetailPage data={loaderData} />;
}

export function ErrorBoundary() {
	return <TrackNotFound />;
}
