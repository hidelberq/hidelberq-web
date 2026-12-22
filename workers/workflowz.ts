/**
 * WorkFlowz (https://workflowz.nw-union.net/) から日記を取得する。
 *
 * WorkFlowz は Cloudflare Access で保護されているため、Access のサービストークン
 * (`CF-Access-Client-Id` / `CF-Access-Client-Secret`) を付けて読み取り API を叩く。
 * サービストークンで読めるのは `GET /api/nodes` だけで、共有ノードのみが見える。
 *
 * 日記の構造 (Workflowy から移行したものと同じ):
 * - 📕 日記 (WORKFLOWZ_DIARY_NODE_ID)
 *     - Thu, Dec 18, 2026              ← 日付ノード (階層1)
 *         - @hidelberq                  ← hidelberq のメンションノード (階層2)
 *             - 〇〇があった             ← 日記の中身 (階層3 以下)
 *
 * 手順:
 * 1. 日記ノードの直下 (`mode=children`) から対象日の日付ノードを探す
 * 2. 日付ノードの部分木 (`mode=subtree`) を取得し、`@hidelberq` の行の子孫を日記として組み立てる
 */

const DEFAULT_BASE_URL = "https://workflowz.nw-union.net";
const MENTION = "hidelberq";

interface WorkflowzNode {
	id: string;
	parentId: string | null;
	sortOrder: number;
	type: "bullet" | "markdown";
	content: string;
	note: string;
	body: string;
	completedAt: string | null;
}

interface WorkflowzConfig {
	baseUrl: string;
	clientId: string;
	clientSecret: string;
	diaryNodeId: string;
}

function getConfig(env: Env): WorkflowzConfig | null {
	const clientId = env.WORKFLOWZ_ACCESS_CLIENT_ID?.trim();
	const clientSecret = env.WORKFLOWZ_ACCESS_CLIENT_SECRET?.trim();
	const diaryNodeId = env.WORKFLOWZ_DIARY_NODE_ID?.trim();
	if (!clientId || !clientSecret || !diaryNodeId) return null;
	const baseUrl = (env.WORKFLOWZ_BASE_URL?.trim() || DEFAULT_BASE_URL).replace(/\/$/, "");
	return { baseUrl, clientId, clientSecret, diaryNodeId };
}

/** WorkFlowz の連携に必要な設定が揃っているか */
export function isWorkflowzConfigured(env: Env): boolean {
	return getConfig(env) !== null;
}

async function fetchNodes(
	config: WorkflowzConfig,
	mode: "children" | "subtree",
	root: string,
): Promise<WorkflowzNode[]> {
	const url = `${config.baseUrl}/api/nodes?mode=${mode}&root=${encodeURIComponent(root)}`;
	const res = await fetch(url, {
		headers: {
			"CF-Access-Client-Id": config.clientId,
			"CF-Access-Client-Secret": config.clientSecret,
			Accept: "application/json",
		},
		// トークンが通らないと Access のログイン画面へリダイレクトされるので、追わずにエラーにする
		redirect: "manual",
	});
	if (!res.ok) {
		throw new Error(`WorkFlowz API error: ${res.status} ${res.statusText} (mode=${mode})`);
	}
	const contentType = res.headers.get("Content-Type") ?? "";
	if (!contentType.includes("application/json")) {
		throw new Error(`WorkFlowz API returned non-JSON response (${contentType}). Access のサービストークン設定を確認してください`);
	}
	const data = (await res.json()) as { ok?: boolean; nodes?: unknown; error?: string };
	if (!data.ok || !Array.isArray(data.nodes)) {
		throw new Error(`WorkFlowz API error: ${data.error ?? "unexpected response"} (mode=${mode})`);
	}
	return data.nodes as WorkflowzNode[];
}

const MONTHS: Record<string, number> = {
	jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12,
};

function toIsoDate(y: number, m: number, d: number): string {
	return `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

/**
 * 日付ノードの見出しから日付を YYYY-MM-DD で取り出す。見つからなければ null。
 * WorkFlowz の日付補完が入れる "Thu, Dec 18, 2026" のほか、"2026-12-18" / "2026/12/18" /
 * "2026年12月18日" も受け付ける (年の無いものは対象外)。
 */
export function extractDateFromContent(content: string): string | null {
	let m = content.match(/\b([A-Za-z]{3})[a-z]*\.?\s+(\d{1,2}),?\s+(\d{4})\b/);
	if (m) {
		const month = MONTHS[m[1].toLowerCase()];
		if (month) return toIsoDate(Number(m[3]), month, Number(m[2]));
	}
	m = content.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
	if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
	m = content.match(/(\d{4})年\s*(\d{1,2})月\s*(\d{1,2})日/);
	if (m) return toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
	return null;
}

/** 見出しに `@hidelberq` のメンションがあるか (`@hidelberq2` のような別名は除く) */
function hasMention(content: string): boolean {
	return new RegExp(`(^|[^A-Za-z0-9_])@${MENTION}(?![A-Za-z0-9_])`).test(content);
}

/** WorkFlowz の記法を外して、プロンプト用の素のテキストにする */
function toPlainText(text: string): string {
	return text
		.replace(/!\[[^\]]*\]\([^)]*\)/g, "") // 画像 ![ラベル](/file/...) は落とす
		.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1") // リンク [ラベル](href) はラベルだけ残す
		.trim();
}

/** 部分木を並び順どおりにたどり、インデント付きのテキストへ組み立てる */
function renderDescendants(
	rootId: string,
	childrenOf: Map<string, WorkflowzNode[]>,
	depth = 0,
): string[] {
	const lines: string[] = [];
	for (const node of childrenOf.get(rootId) ?? []) {
		const indent = "  ".repeat(depth);
		const content = toPlainText(node.content);
		if (content) lines.push(`${indent}${content}`);
		const note = toPlainText(node.note);
		if (note) lines.push(`${indent}  ${note}`);
		if (node.type === "markdown") {
			const body = toPlainText(node.body);
			if (body) lines.push(...body.split("\n").map((l) => `${indent}  ${l}`));
		}
		lines.push(...renderDescendants(node.id, childrenOf, depth + 1));
	}
	return lines;
}

/**
 * 指定日 (YYYY-MM-DD) の hidelberq の日記を WorkFlowz から取得する。
 * 日記が無ければ null。設定不足や API エラーは例外を投げる。
 */
export async function fetchDiaryFromWorkflowz(
	env: Env,
	targetDate: string,
): Promise<string | null> {
	const config = getConfig(env);
	if (!config) {
		throw new Error(
			"WORKFLOWZ_ACCESS_CLIENT_ID / WORKFLOWZ_ACCESS_CLIENT_SECRET / WORKFLOWZ_DIARY_NODE_ID が設定されていません",
		);
	}

	// 階層1: 日付ノードを探す
	const dateNodes = await fetchNodes(config, "children", config.diaryNodeId);
	const dateNode = dateNodes.find((n) => extractDateFromContent(n.content) === targetDate);
	if (!dateNode) {
		console.log(`No diary entry found for ${targetDate}`);
		return null;
	}
	console.log(`Found diary node for ${targetDate}: ${dateNode.id}`);

	// 階層2 以下: 日付ノードの部分木をまとめて取得
	const subtree = await fetchNodes(config, "subtree", dateNode.id);
	const childrenOf = new Map<string, WorkflowzNode[]>();
	for (const node of subtree) {
		if (!node.parentId) continue;
		const list = childrenOf.get(node.parentId) ?? [];
		list.push(node);
		childrenOf.set(node.parentId, list);
	}
	for (const list of childrenOf.values()) {
		list.sort((a, b) => a.sortOrder - b.sortOrder);
	}

	const mentionNode = (childrenOf.get(dateNode.id) ?? []).find((n) => hasMention(n.content));
	if (!mentionNode) {
		console.log(`No @${MENTION} mention found for ${targetDate}`);
		return null;
	}

	const diaryText = renderDescendants(mentionNode.id, childrenOf).join("\n").trim();
	if (!diaryText) {
		console.log(`@${MENTION} mention for ${targetDate} has no diary entries`);
		return null;
	}
	console.log(`Diary content for ${targetDate} (${diaryText.length} chars)`);
	return diaryText;
}

/**
 * Cron 用: 設定が無い・取得に失敗したときは null を返し、呼び出し側で天気にフォールバックさせる。
 */
export async function fetchDiary(env: Env, targetDate: string): Promise<string | null> {
	if (!isWorkflowzConfigured(env)) {
		console.log("WorkFlowz is not configured, skipping diary fetch");
		return null;
	}
	try {
		return await fetchDiaryFromWorkflowz(env, targetDate);
	} catch (e) {
		console.error("Failed to fetch diary from WorkFlowz:", e);
		return null;
	}
}
