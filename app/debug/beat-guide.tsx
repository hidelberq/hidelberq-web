import { useState } from "react";
import {
	BEAT_PRESETS,
	DEFAULT_DURATION_RANGE,
	DIRECTIVE_EXAMPLES,
	type BeatSelection,
	composeStyle,
	getPreset,
	selectBeat,
	splitBeatDirectives,
} from "~/hiphop/beat-styles";

/**
 * 日記での曲の指定 (#beat 行) の書き方と、曲調の候補の一覧。
 * 書いてみた内容がどう読まれるかをその場で確かめられる (Suno・Gemini は呼ばないのでクレジットは使わない)。
 */
export function BeatGuide({
	onUseStyle,
}: {
	onUseStyle: (style: string, title: string | null) => void;
}) {
	const [sample, setSample] = useState("今日は一日中雨だった\n#beat ジャズ 90bpm 夜っぽく タイトル:雨の帰り道");
	const [selection, setSelection] = useState<BeatSelection | null>(null);
	const { diary, directive } = splitBeatDirectives(sample);
	const preset = getPreset(directive?.presetId);

	// 「試す」を押したときだけ乱数を使う (描画のたびに変わらないように)
	const handleTry = () => setSelection(selectBeat(directive));
	const previewStyle = selection
		? composeStyle([
				selection.preset.genre,
				`${selection.bpm}bpm`,
				"instrumental",
				selection.instruments.join(", "),
			])
		: null;

	return (
		<div className="mb-4 border border-gray-800 rounded-lg p-4 bg-gray-900/30">
			<h3 className="text-sm font-semibold text-amber-400 mb-2">
				日記で曲調を指定する (#beat)
			</h3>
			<div className="text-xs text-gray-400 space-y-1 mb-3">
				<p>
					WorkFlowz の日記 (@hidelberq の下ならどの階層でも) に、行の先頭が{" "}
					<code className="text-amber-300">#beat</code> (または{" "}
					<code className="text-amber-300">#ビート</code>、打ち間違いの <code className="text-amber-300">#beet</code> も可) の行を書くと、翌朝のトラックの曲調を指定できます。
					ほかのメンバーの日記に <code>#beat</code> 行があれば、その人のぶんも 1 日 1 曲 (全体で 3 人まで) 作り、その日の別テイクとして残します。
					書かなければ下の候補からランダムに選ばれます (前日と同じ曲調は避けます)。
				</p>
				<p>
					曲調の呼び名・<code>90bpm</code>・長さ (<code>3分</code> / <code>2分30秒</code> / <code>200秒</code>)・<code>タイトル:〇〇</code> を書けます。タイトルの後ろに曲調を続けるときは <code>タイトル:「〇〇」</code> と括るか <code>/</code> で区切ってください (区切らないと行末までがタイトルになります)。
					長さを書かなければ曲調ごとの範囲 (既定 {DEFAULT_DURATION_RANGE[0]}〜{DEFAULT_DURATION_RANGE[1]} 秒) からランダムです。それ以外の言葉 (「ピアノ多めで」など) も雰囲気の指定として使います。
					<code>#beat</code> の行は日記本文から外すので、ヒーロー画像や公開ページの日記には出ません。行の途中の <code>#beat</code> は指定になりません。
				</p>
				<ul className="list-disc list-inside text-gray-500">
					{DIRECTIVE_EXAMPLES.map((example) => (
						<li key={example}>
							<code className="text-gray-300">{example}</code>
						</li>
					))}
				</ul>
			</div>

			<label className="block text-xs text-gray-400 mb-1">試しに書いてみる</label>
			<textarea
				value={sample}
				onChange={(e) => {
					setSample(e.target.value);
					setSelection(null);
				}}
				rows={3}
				className="w-full bg-gray-900 border border-gray-700 rounded px-3 py-2 text-sm text-gray-300 focus:border-amber-500/50 focus:outline-none resize-y"
			/>
			<dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
				<dt className="text-gray-500">曲調</dt>
				<dd className="text-gray-300">
					{directive ? (preset ? `${preset.label} (${preset.id})` : "指定なし → ランダム") : "#beat 行なし → ランダム"}
				</dd>
				<dt className="text-gray-500">BPM</dt>
				<dd className="text-gray-300">{directive?.bpm ?? "曲調の範囲からランダム"}</dd>
				<dt className="text-gray-500">長さ</dt>
				<dd className="text-gray-300">
					{directive?.durationSeconds
						? formatDuration(directive.durationSeconds)
						: `${formatRange(preset?.duration ?? DEFAULT_DURATION_RANGE)} からランダム`}
				</dd>
				<dt className="text-gray-500">タイトル</dt>
				<dd className="text-gray-300">{directive?.title ?? "日記から自動"}</dd>
				<dt className="text-gray-500">雰囲気の指定</dt>
				<dd className="text-gray-300">{directive?.hint ?? "なし"}</dd>
				<dt className="text-gray-500">残る日記本文</dt>
				<dd className="text-gray-300 whitespace-pre-wrap">{diary || "(なし → 気分は天気から)"}</dd>
			</dl>
			<div className="mt-3 flex flex-wrap items-center gap-2">
				<button
					type="button"
					onClick={handleTry}
					className="text-xs text-amber-400 hover:text-amber-300 px-3 py-1.5 rounded border border-amber-500/30 bg-amber-500/10 hover:bg-amber-500/20"
				>
					曲調を選んでみる
				</button>
				{previewStyle && (
					<button
						type="button"
						onClick={() => onUseStyle(previewStyle, directive?.title ?? null)}
						className="text-xs text-purple-400 hover:text-purple-300 px-3 py-1.5 rounded border border-purple-500/30 bg-purple-500/10 hover:bg-purple-500/20"
					>
						カスタム生成に入れる
					</button>
				)}
			</div>
			{selection && (
				<p className="mt-2 text-xs text-gray-400">
					選ばれた曲調: {selection.preset.label} / {selection.bpm}bpm / {formatDuration(selection.durationSeconds)}
				</p>
			)}
			{previewStyle && (
				<p className="mt-2 text-xs text-gray-300 break-words">
					<span className="text-gray-500">スタイル (気分の言葉は本番では Gemini が日記から足します): </span>
					{previewStyle}
				</p>
			)}

			<details className="mt-3">
				<summary className="text-xs text-gray-400 cursor-pointer">曲調の候補 ({BEAT_PRESETS.length}種類)</summary>
				<table className="mt-2 w-full text-xs">
					<thead>
						<tr className="text-gray-500 text-left">
							<th className="py-1 pr-2 font-normal">曲調</th>
							<th className="py-1 pr-2 font-normal">BPM</th>
							<th className="py-1 pr-2 font-normal">長さ</th>
							<th className="py-1 font-normal">呼び名</th>
						</tr>
					</thead>
					<tbody>
						{BEAT_PRESETS.map((p) => (
							<tr key={p.id} className="border-t border-gray-800 text-gray-300 align-top">
								<td className="py-1 pr-2 whitespace-nowrap">{p.label}</td>
								<td className="py-1 pr-2 whitespace-nowrap">
									{p.bpm[0]}–{p.bpm[1]}
								</td>
								<td className="py-1 pr-2 whitespace-nowrap">{formatRange(p.duration ?? DEFAULT_DURATION_RANGE)}</td>
								<td className="py-1 text-gray-400">{p.aliases.join(" / ")}</td>
							</tr>
						))}
					</tbody>
				</table>
			</details>
		</div>
	);
}

function formatDuration(seconds: number): string {
	const m = Math.floor(seconds / 60);
	const s = seconds % 60;
	return s === 0 ? `${m}分` : `${m}分${s}秒`;
}

function formatRange([min, max]: [number, number]): string {
	return `${formatDuration(min)}〜${formatDuration(max)}`;
}
