-- Hiphop トラックの候補 (テイク) を残すテーブル。生成し直しても前の曲を消さずに残す
CREATE TABLE `hiphop_track_takes` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`date` text NOT NULL,
	`type` text NOT NULL,
	`r2_key` text NOT NULL,
	`backup_url` text,
	`title` text,
	`prompt` text,
	`style` text,
	`duration` integer,
	`diary_content` text,
	`source` text NOT NULL,
	`suno_task_id` text,
	`suno_audio_id` text,
	`created_at` integer DEFAULT (strftime('%s', 'now'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `hiphop_track_takes_r2_key_unique` ON `hiphop_track_takes` (`r2_key`);
--> statement-breakpoint
CREATE INDEX `hiphop_track_takes_date_type_idx` ON `hiphop_track_takes` (`date`,`type`);
--> statement-breakpoint
-- 今あるインストのトラックを最初のテイクとして登録する (既存データは変えない)
INSERT INTO `hiphop_track_takes` (`date`, `type`, `r2_key`, `backup_url`, `title`, `prompt`, `style`, `duration`, `diary_content`, `source`, `suno_task_id`, `created_at`)
SELECT `date`, `type`, `r2_key`, `backup_url`, `title`, `prompt`, `style`, `duration`, `diary_content`, `source`, `suno_task_id`, `created_at`
FROM `hiphop_tracks`
WHERE `type` = 'instrumental' AND `r2_key` IS NOT NULL;
