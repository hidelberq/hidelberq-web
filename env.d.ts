// Cloudflare Workers シークレットの型定義
// wrangler secret で管理される変数は wrangler types で生成されないため手動で宣言
declare namespace Cloudflare {
	interface Env {
		GEMINI_API_KEY: string;
		// WorkFlowz (日記) を読むための Cloudflare Access サービストークン
		WORKFLOWZ_ACCESS_CLIENT_ID: string;
		WORKFLOWZ_ACCESS_CLIENT_SECRET: string;
		// WorkFlowz の「📕 日記」ノードのフル UUID
		WORKFLOWZ_DIARY_NODE_ID: string;
		// 省略時は https://workflowz.nw-union.net
		WORKFLOWZ_BASE_URL?: string;
		ACTIVITY_API_KEY: string;
		GOOGLE_BOOKS_API_KEY: string;
		SUNO_API_KEY: string;
	}
}
