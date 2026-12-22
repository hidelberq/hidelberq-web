/**
 * Hiphop トラックのファイル名 (R2 のキー・ダウンロード名) を作る。
 *
 * R2 のキー: hiphop/2026-12-23/2026-12-23_視界良好_1a2b3c4d.mp3
 * - 日付と曲名でファイル一覧を見ても何の曲かわかる
 * - 最後の短い ID で、同じ日・同じ曲名 (Suno は 1 回で同名の曲を 2 つ返す) でも上書きしない
 * - 区切りは「_」。日付の「-」や曲名に入る「-」と混ざらないようにする
 *
 * ダウンロード名: 2026-12-23_視界良好.mp3 (ID は付けない。曲名を変えたらダウンロード名も変わる)
 */

const TITLE_MAX_CHARS = 40;

/** 曲名をファイル名に使える形にする (日本語はそのまま、パスや URL で困る記号と空白は「-」に) */
export function sanitizeTitleForFilename(title: string | null | undefined): string {
	if (!title) return "";
	const cleaned = title
		.normalize("NFKC")
		// パス区切り・URL で意味を持つ記号・Windows で使えない記号・制御文字・空白
		.replace(/[\s/\\?#%&*:|"'<>+=;,@$`^{}[\]~\u0000-\u001f\u007f]+/g, "-")
		.replace(/-{2,}/g, "-")
		.replace(/^[-.]+|[-.]+$/g, "");
	// 絵文字などを途中で切らないよう、文字 (コードポイント) 単位で切り詰める
	return Array.from(cleaned).slice(0, TITLE_MAX_CHARS).join("").replace(/[-.]+$/g, "");
}

/** 短い ID (英数字 8 文字)。Suno の曲 ID があればその先頭、無ければ時刻から作る */
export function shortTrackId(sunoAudioId: string | null | undefined, now: number = Date.now()): string {
	const fromSuno = (sunoAudioId ?? "").replace(/[^A-Za-z0-9]/g, "").slice(0, 8);
	return fromSuno || now.toString(36);
}

/** テイクの R2 キー */
export function buildTakeR2Key(
	date: string,
	title: string | null | undefined,
	sunoAudioId: string | null | undefined,
	now: number = Date.now(),
): string {
	const safeTitle = sanitizeTitleForFilename(title);
	const id = shortTrackId(sunoAudioId, now);
	const name = safeTitle ? `${date}_${safeTitle}_${id}` : `${date}_${id}`;
	return `hiphop/${date}/${name}.mp3`;
}

/** ダウンロードするときのファイル名 */
export function buildDownloadFileName(
	date: string,
	title: string | null | undefined,
	ext: string,
	fallbackLabel: string,
): string {
	const safeTitle = sanitizeTitleForFilename(title);
	return `${date}_${safeTitle || fallbackLabel}.${ext}`;
}

/**
 * Content-Disposition ヘッダー。日本語のファイル名は filename* (RFC 5987) で渡し、
 * 古いクライアント向けに英数字だけの filename も付ける
 */
export function attachmentContentDisposition(fileName: string, asciiFallback: string): string {
	const fallback = asciiFallback.replace(/[^A-Za-z0-9._-]/g, "_");
	return `attachment; filename="${fallback}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
