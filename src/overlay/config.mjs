/* 変えてよい設定はここだけに置く。 */

/**
 * 書き出した動画の右下に入れる名前。null なら入れない（チェックの欄も出さない）。
 * 例: { name: "○○ボート部", url: "example.com" }
 * @type {{ name: string, url: string } | null}
 */
export const EXPORT_MARK = null;

/** 書き出した動画のファイル名（拡張子は自動で付く） */
export const EXPORT_NAME = "karada-kasane";

/** 選んだ動画の、最初に入る区間の長さ（秒） */
export const DEFAULT_SPAN = 12;

/** 重ねるのは A の最初の何本か */
export const MAX_STROKES = 3;
