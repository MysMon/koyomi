/**
 * @packageDocumentation
 * Koyomi のコア型定義。
 *
 * このファイルはライブラリ全体の「仕様」であり、core / react の全モジュールが
 * この型定義に従って実装される。core モジュールは React に依存しない。
 */

/**
 * カレンダーのビュー種別。
 *
 * - `month` — 月表示（グリッド）
 * - `week` — 週表示（時間グリッド、7日）
 * - `day` — 日表示（時間グリッド、1日）
 * - `list` — リスト表示（予定を日付ごとに列挙）
 * - `year` — 年表示（12 ヶ月分のミニ月グリッド）
 * - `multiMonth` — 複数月表示（連続する N ヶ月の月グリッドを縦に並べる）
 * - `resource` — リソース表示（1 日、列 = リソース × 縦 = 時間）
 * - `timeline` — タイムライン表示（横 = 時間 × 行 = リソース）
 */
export type CalendarViewType =
  | 'month'
  | 'week'
  | 'day'
  | 'list'
  | 'year'
  | 'multiMonth'
  | 'resource'
  | 'timeline';

/**
 * IANA タイムゾーン ID。
 *
 * @example 'Asia/Tokyo', 'America/New_York', 'UTC'
 */
export type TimeZoneId = string;

/** イベントを一意に識別する ID。 */
export type EventId = string;

/**
 * カレンダーのリソース（会議室・設備・担当者など、予定の割当先）。
 *
 * リソースビュー・タイムラインビューの列/行になる。表示順は
 * {@link CalendarOptions.resources} 配列の並び順（`order` フィールドは持たない）。
 */
export interface CalendarResource {
  /** 一意な ID。重複する場合は先頭のリソースが優先される（先勝ち）。 */
  id: string;
  /** 表示名。 */
  title: string;
  /**
   * 表示色（CSS の color 値）。リソース/タイムラインビューの列/行見出しと、
   * そのビュー内で `event.color` 未指定のイベントの既定色になる
   * （イベント自身の `color` が常に優先。既存ビューの描画には影響しない）。
   */
  color?: string;
  /**
   * 親リソースの ID。指定するとリソース/タイムラインビューでこのリソースを子として
   * ツリー内に配置する（深さは任意段。タイムラインは行のツリー、リソースビューは
   * ツリー順の列＋列グループ見出し行）。参照先のない ID・循環参照（自己参照含む）は
   * 孤立したルート（深さ 0）として扱う。省略時（既定）はルート。
   */
  parentId?: string;
  /** 利用者定義の任意データ。ライブラリは内容に関知しない。 */
  extendedProps?: Record<string, unknown>;
}

/** 曜日番号。0 = 日曜日、1 = 月曜日、…、6 = 土曜日。 */
export type Weekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

/**
 * 日時範囲。`end` は排他的（範囲に含まれない）。
 */
export interface DateRange {
  /** 範囲の開始（含む）。 */
  start: Date;
  /** 範囲の終了（含まない）。 */
  end: Date;
}

/**
 * カレンダーイベント（ソースデータ）。
 *
 * 利用者がカレンダーに与える予定の定義。繰り返し予定の場合は 1 件の
 * `CalendarEvent` が複数の {@link EventOccurrence}（オカレンス）に展開される。
 *
 * @remarks
 * - 終日イベント（`allDay: true`）の `start` / `end` は日付として解釈され、
 *   `end` は **排他的**（例: 7/1〜7/2 の 2 日間の予定は `start: '2026-07-01'`,
 *   `end: '2026-07-03'`）。
 * - 時間指定イベントの `end` も排他的（`start <= t < end` の区間を占有する）。
 * - 文字列で日時を与える場合は ISO 8601 形式。オフセットなしの文字列
 *   （例: `'2026-07-01T10:00:00'`）は `timeZone`（未指定ならカレンダーの
 *   表示タイムゾーン）の現地時刻として解釈される。
 */
export interface CalendarEvent {
  /** 一意な ID。繰り返し例外（オーバーライド）イベントも独自の ID を持つ。 */
  id: EventId;
  /** 予定のタイトル。 */
  title: string;
  /** 開始日時。終日イベントの場合は日付（`'YYYY-MM-DD'` も可）。 */
  start: Date | string;
  /**
   * 終了日時（排他的）。終日イベントの場合は日付（排他的）。
   * 省略時は、時間指定イベントは開始から {@link CalendarOptions.defaultEventMinutes} 分、
   * 終日イベントは 1 日とみなす。
   */
  end?: Date | string;
  /** 終日イベントかどうか。既定は `false`。 */
  allDay?: boolean;
  /**
   * このイベントのタイムゾーン。
   * 繰り返しの展開（「毎日 9:00」の現地時刻の維持、DST 跨ぎ）に使用される。
   * 省略時はカレンダーの表示タイムゾーン。
   */
  timeZone?: TimeZoneId;
  /**
   * RFC 5545 の繰り返しルール。
   * `'FREQ=WEEKLY;BYDAY=MO,WE'` のような本体のみ、または
   * `'RRULE:FREQ=WEEKLY;BYDAY=MO,WE'` 形式を受け付ける。
   * `DTSTART` は {@link CalendarEvent.start} から自動的に補われる。
   */
  rrule?: string;
  /**
   * 繰り返しから除外するオカレンスの開始日時（EXDATE 相当）。
   * 「この予定のみ削除」したオカレンスがここに追加される。
   */
  exdates?: readonly (Date | string)[];
  /**
   * 繰り返しに追加するオカレンスの開始日時（RFC 5545 の RDATE 相当）。
   * `rrule` のパターン外の日時にオカレンスを追加できる。`rrule` と併用でき、
   * `rrule` なしで `rdates` のみの指定も可能（`start` ＋ `rdates` がオカレンスになる）。
   * `exdates` と重複する日時は除外が優先される。
   */
  rdates?: readonly (Date | string)[];
  /**
   * 繰り返し例外（オーバーライド）イベントの場合、元となる繰り返しイベントの ID。
   * 「この予定のみ変更」した場合に、変更後の単発イベントがこの参照を持つ。
   */
  recurringEventId?: EventId;
  /**
   * 繰り返し例外イベントの場合、置き換え対象となるオカレンスの本来の開始日時。
   * 展開時に、この日時のオカレンスがオーバーライドの内容で置き換えられる。
   */
  originalStart?: Date | string;
  /** 表示色。デフォルトテーマでは背景色として使用される（CSS の color 値）。 */
  color?: string;
  /**
   * 割当先のリソース ID（{@link CalendarResource.id}）。
   * 省略時は「未割り当て」として扱われる（リソース/タイムラインビューの
   * 未割り当てレーンに表示される）。他のビューの表示には影響しない。
   * {@link CalendarEvent.resourceIds} が指定されている場合、このフィールドは無視される。
   */
  resourceId?: string;
  /**
   * 割当先のリソース ID の一覧（複数リソース割当）。指定すると、リソース/タイムライン
   * ビューで割当先の各レーンに同一オカレンスが表示される（Google カレンダーの
   * 複数会議室割当相当）。重複する ID は 1 件として扱われる。
   *
   * このフィールドを指定した場合（空配列を含む）、{@link CalendarEvent.resourceId} は
   * 無視される。空配列は「未割り当て」を意味する。省略時は `resourceId`（単一割当）に
   * 従う。他のビューの表示には影響しない。
   */
  resourceIds?: readonly string[];
  /** 場所。 */
  location?: string;
  /** 説明文。 */
  description?: string;
  /**
   * ドラッグ移動・リサイズを許可するか。既定は `true`。
   * `false` の場合、表示・クリックは可能だが変更操作は無効になる。
   */
  editable?: boolean;
  /**
   * このイベントに他のイベントを重ねてよいかどうか。省略時は
   * {@link CalendarOptions.eventOverlap}（既定 `true`）に従う。
   *
   * 判定は「動かしている側（ドラッグ/リサイズ/キーボード操作の対象、または
   * 新規作成・外部ドラッグ）」と「重ねられる側（既存に配置されている側）」の
   * 双方の実効値（`overlap` ?? {@link CalendarOptions.eventOverlap}）を見て、
   * どちらかが `false` なら重なりを拒否する。
   */
  overlap?: boolean;
  /**
   * このイベントのドロップ先を制限する。省略時は {@link CalendarOptions.eventConstraint} に従う。
   * 移動・リサイズのドラッグ対象がこのイベント自身のときにのみ使われる
   * （新規作成・外部ドラッグ受け入れでは常に {@link CalendarOptions.eventConstraint} を使う）。
   * 終日イベントには適用されない。
   */
  constraint?: 'businessHours' | readonly BusinessHoursRule[];
  /** 利用者定義の任意データ。ライブラリは内容に関知しない。 */
  extendedProps?: Record<string, unknown>;
}

/**
 * イベントのオカレンス。
 *
 * {@link CalendarEvent} を表示範囲に対して展開した結果の 1 回分。
 * 単発イベントは 1 件のオカレンスになり、繰り返しイベントは範囲内の回数分の
 * オカレンスになる。`start` / `end` は絶対時刻（時点）。
 */
export interface EventOccurrence {
  /**
   * オカレンスを一意に識別するキー。React の `key` などに利用できる。
   * 形式: `` `${eventId}@${startのISO文字列}` ``
   */
  key: string;
  /** 元イベントの ID（オーバーライドの場合はオーバーライドイベントの ID）。 */
  eventId: EventId;
  /** 元の {@link CalendarEvent}（オーバーライドの場合はオーバーライドイベント）。 */
  event: CalendarEvent;
  /** このオカレンスの開始（絶対時刻）。 */
  start: Date;
  /** このオカレンスの終了（絶対時刻、排他的）。 */
  end: Date;
  /** 終日イベントかどうか。 */
  allDay: boolean;
  /** 繰り返しイベント由来のオカレンスかどうか（オーバーライド含む）。 */
  isRecurring: boolean;
  /**
   * 繰り返し由来の場合、このオカレンスの本来の開始日時。
   * 「この予定のみ変更/削除」の照合キーとして使用する。
   * オーバーライドの場合は元のオカレンスの開始日時、それ以外は `start` と同値。
   */
  originalStart: Date;
}

/**
 * 繰り返しイベントの編集・削除の適用範囲。
 * Google カレンダーの「この予定 / これ以降のすべての予定 / すべての予定」に対応する。
 *
 * - `this` — このオカレンスのみ
 * - `thisAndFollowing` — このオカレンスとそれ以降のすべて
 * - `all` — 繰り返し全体
 */
export type RecurringEditScope = 'this' | 'thisAndFollowing' | 'all';

/**
 * イベントの変更内容（部分更新）。
 * `id` 以外のすべてのフィールドを変更できる。
 *
 * @remarks
 * キーが存在し値が `undefined` のフィールドは「削除」を意味する
 * （例: `{ rrule: undefined }` で繰り返しを解除する。ただし必須フィールドの
 * `title` / `start` は削除されず元の値が維持される）。
 * `exactOptionalPropertyTypes: true` の利用者コードでもこのリテラルを
 * そのまま書けるように、各フィールドは明示的に `| undefined` を許容する。
 */
export type CalendarEventPatch = {
  [K in keyof Omit<CalendarEvent, 'id'>]?: Omit<CalendarEvent, 'id'>[K] | undefined;
};

/**
 * 1 件のイベントに対する変更前後のスナップショット。undo（元に戻す）UI の実装に使う。
 *
 * - `before` のみ（`after` なし）— そのイベントは削除された
 * - `after` のみ（`before` なし）— そのイベントは新規作成された
 *   （`scope: 'this'` によるオーバーライド生成、`scope: 'thisAndFollowing'` による
 *   分割後の新シリーズなど）
 * - 両方あり — そのイベントの内容が変更された（EXDATE 追加・`recurringEventId` の
 *   付け替えなど、他イベントの操作に伴う副次的な変更も含む）
 *
 * {@link CalendarApi.updateEvent} / {@link CalendarApi.deleteEvent} の戻り値、
 * および React 層の `onEventChange` / `onEventDelete` コールバックのペイロード
 * （`changes` フィールド）で使われる。
 */
export interface EventChangeEntry {
  /** 変更前のイベント。新規作成の場合は存在しない。 */
  before?: CalendarEvent;
  /** 変更後のイベント。削除の場合は存在しない。 */
  after?: CalendarEvent;
  /**
   * 変更前の一覧内での位置（`before` を持つエントリ）。新規作成のみ（`before`
   * を持たない）のエントリは変更後の一覧内での位置。
   *
   * `applyEventChangeEntries`（undo/redo）が削除の取り消し・作成のやり直しで
   * 挿入位置を復元するために使う。省略時は末尾に挿入される。
   * `applyEventChangeEntriesWithApplied` が返す `applied` のエントリでは、
   * 適用時点の実際の位置へ更新される。
   */
  index?: number;
}

// ---------------------------------------------------------------------------
// ビューモデル
// ---------------------------------------------------------------------------

/**
 * 週内に配置された帯状のイベントセグメント。
 *
 * 月ビューの各週、および週/日ビューの終日イベント行で使用される。
 * 複数日にまたがるイベントは週ごとに分割され、それぞれがセグメントになる。
 */
export interface EventSegment {
  /** 対応するオカレンス。 */
  occurrence: EventOccurrence;
  /** 週内での開始列（0 起点。週の 1 日目 = 0）。 */
  startCol: number;
  /** 専有する列数（1 以上）。 */
  span: number;
  /** 縦方向のレーン番号（0 起点）。同じレーンのセグメント同士は重ならない。 */
  lane: number;
  /** イベントの実際の開始がこの週より前にあるか（「←続く」表示用）。 */
  continuesBefore: boolean;
  /** イベントの実際の終了がこの週より後にあるか（「続く→」表示用）。 */
  continuesAfter: boolean;
  /**
   * あふれ（月ビューの `dayMaxEvents`、または週/日ビューの終日行の
   * `allDayMaxEvents` の超過）により非表示にすべきセグメントか。
   * `true` のセグメントは「+N 件」に集約される。
   */
  hidden: boolean;
}

/** 月ビューの 1 日分。 */
export interface MonthDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 表示中の月に属する日かどうか（前後月の日付は `false`）。 */
  inCurrentMonth: boolean;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /** その日の「+N 件」に集約された非表示イベント数。0 なら全件表示。 */
  overflowCount: number;
}

/** 月ビューの 1 週分。 */
export interface MonthWeek {
  /** この週の 7 日分。 */
  days: readonly MonthDay[];
  /**
   * この週に表示するイベントセグメント（レーン割当済み）。
   * `hidden: true` のものは「+N 件」に集約される。
   */
  segments: readonly EventSegment[];
  /** この週で使用されるレーン数（表示分のみ）。 */
  laneCount: number;
  /**
   * この週の ISO 8601 週番号（表示タイムゾーン基準）。
   * {@link CalendarOptions.weekStartsOn} の値によらず、週内の木曜日を基準に算出する
   * （詳細は {@link isoWeekNumberOfWeek} を参照）。
   * {@link CalendarOptions.showWeekNumbers} が `false`（既定）のときは `null`。
   */
  weekNumber: number | null;
}

/** 月ビューのビューモデル。 */
export interface MonthViewModel {
  type: 'month';
  /** 表示対象月の 1 日（表示タイムゾーンベース）。 */
  anchor: Date;
  /** 週の配列（4〜6 週）。 */
  weeks: readonly MonthWeek[];
  /** 曜日ヘッダー（週開始曜日の設定順）。 */
  weekdays: readonly Weekday[];
}

/**
 * 時間グリッド（週/日ビュー）に配置されたオカレンス。
 * 位置はすべて割合・分単位で表現され、ピクセルには依存しない。
 */
export interface PositionedOccurrence {
  /** 対応するオカレンス。 */
  occurrence: EventOccurrence;
  /**
   * 日内での表示開始（その日の 0:00 からの分。日境界、または表示時間帯
   * （{@link CalendarOptions.slotMinTime}/{@link CalendarOptions.slotMaxTime}）を
   * またぐ場合はクランプ済み）。
   */
  startMinutes: number;
  /**
   * 日内での表示終了（分、排他的。日境界、または表示時間帯を
   * またぐ場合はクランプ済み）。
   */
  endMinutes: number;
  /** 水平位置の左端（0〜1 の割合）。 */
  left: number;
  /** 水平方向の幅（0〜1 の割合）。 */
  width: number;
  /**
   * オカレンスの実際の開始が、この日の表示範囲（日境界、または表示時間帯の開始）
   * より前にあるか。
   */
  continuesBefore: boolean;
  /**
   * オカレンスの実際の終了が、この日の表示範囲（日境界、または表示時間帯の終了）
   * より後に続くか。
   */
  continuesAfter: boolean;
}

/** 時間グリッドビューの 1 日分。 */
export interface TimeGridDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /** 曜日（表示タイムゾーン基準）。 */
  weekday: Weekday;
  /** この日に配置された時間指定イベント。 */
  items: readonly PositionedOccurrence[];
  /**
   * この日の終日行で「+N 件」に集約された非表示セグメントの数
   * （{@link CalendarOptions.allDayMaxEvents} の超過により `hidden: true` になった、
   * この日の列を覆うセグメントの数）。`allDayMaxEvents` 未指定時は常に `0`。
   */
  allDayOverflowCount: number;
  /**
   * この日自身の 0:00 を基準に算出した主軸＋追加軸（{@link CalendarOptions.timeAxisZones}）の
   * 時間軸配列。{@link TimeGridViewModel.timeAxes}（表示範囲の最初の日を基準にした、
   * 週全体で共有する 1 組の値）とは異なり、こちらは日ごとに個別計算されるため、
   * 追加軸のタイムゾーンで表示範囲の途中に DST 切替がある週でも、切替後の日のラベルが
   * 正しいオフセットになる。`timeAxisZones` 未指定時は主軸のみの 1 要素配列。
   */
  timeAxes: readonly TimeAxis[];
  /**
   * {@link TimeGridViewModel.slots} と同じ並びで、各スロットが
   * {@link CalendarOptions.businessHours} の営業時間内かどうかを示す
   * （この日の曜日 {@link TimeGridDay.weekday} 基準で判定）。
   * `businessHours` 未指定時はすべて `isBusinessHours: false`。
   */
  businessHourSlots: readonly BusinessHourSlot[];
}

/** 時間グリッドの目盛り 1 つ分。 */
export interface TimeSlot {
  /** その日の 0:00 からの分。 */
  minutes: number;
  /** 表示ラベル（例: `'09:00'`）。 */
  label: string;
}

/**
 * 営業時間の指定 1 件分。
 *
 * `daysOfWeek` に該当する曜日について、`startTime`〜`endTime`（ともに `'HH:mm'` 形式、
 * `endTime` は排他的）の間を営業時間として扱う。複数件を配列で渡すことで、
 * 曜日ごとに異なる時間帯を指定できる。
 */
export interface BusinessHoursRule {
  /** 対象の曜日一覧。 */
  daysOfWeek: readonly Weekday[];
  /** 開始時刻（`'HH:mm'` 形式）。 */
  startTime: string;
  /**
   * 終了時刻（`'HH:mm'` 形式）。`startTime` より後である必要があり、この時刻自体は含まない。
   * 日の終端を表す特例として `'24:00'` も指定できる（`startTime` には指定できない）。
   */
  endTime: string;
}

/**
 * タイムラインビューの営業時間帯 1 本分（表示分座標系）。
 *
 * {@link TimelineViewModel.businessHourRanges} の要素。`startMinutes`/`endMinutes` は
 * 範囲先頭からの分（{@link TimelineItem.startMinutes} と同じ座標系）で、`endMinutes` は
 * 排他的（{@link BusinessHoursRule.endTime} と同じ扱い）。
 */
export interface BusinessHourRange {
  /** 開始（表示分、範囲先頭からの分）。 */
  startMinutes: number;
  /** 終了（表示分、範囲先頭からの分）。この分自体は含まない。 */
  endMinutes: number;
}

/** 営業時間内フラグを付与した時間グリッドのスロット。 */
export interface BusinessHourSlot {
  /** その日の 0:00 からの分（{@link TimeSlot.minutes} と同じ並び）。 */
  minutes: number;
  /**
   * {@link CalendarOptions.businessHours} の指定に基づき、このスロットが
   * 営業時間内かどうか。`businessHours` 未指定時は常に `false`。
   */
  isBusinessHours: boolean;
}

/**
 * 週/日ビュー（時間グリッド）の時間軸 1 本分。
 *
 * 主軸（表示タイムゾーン）、または {@link CalendarOptions.timeAxisZones} で
 * 追加した軸（Google カレンダーのセカンダリタイムゾーン相当）を表す。
 */
export interface TimeAxis {
  /**
   * この軸のタイムゾーン。
   * {@link TimeGridViewModel.timeAxes} の先頭要素（主軸）は表示タイムゾーンと一致する。
   */
  timeZone: TimeZoneId;
  /**
   * この軸のスロットごとのラベル情報。要素数・`minutes` は主軸の
   * {@link TimeGridViewModel.slots} と同じ並び（対応するインデックスキー）で、
   * `label` はこの軸のタイムゾーンにおける現地時刻ラベル。
   */
  slots: readonly TimeSlot[];
}

/** 週/日ビュー（時間グリッド）のビューモデル。 */
export interface TimeGridViewModel {
  type: 'timeGrid';
  /** `'week'` または `'day'`。 */
  viewType: 'week' | 'day';
  /** 表示する日（週なら 7 日、日なら 1 日）。 */
  days: readonly TimeGridDay[];
  /** 終日イベント行のセグメント（週単位の帯レイアウト、レーン割当済み）。 */
  allDaySegments: readonly EventSegment[];
  /** 終日イベント行のレーン数。 */
  allDayLaneCount: number;
  /**
   * 時間軸の目盛り（{@link CalendarOptions.slotMinutes} 間隔）。
   * {@link CalendarOptions.slotMinTime}/{@link CalendarOptions.slotMaxTime} で
   * 表示時間帯を制限している場合、その範囲内のみの目盛りになる。
   */
  slots: readonly TimeSlot[];
  /** {@link CalendarOptions.slotMinTime} を分に変換した値（0〜1439）。 */
  slotMinTimeMinutes: number;
  /** {@link CalendarOptions.slotMaxTime} を分に変換した値（1〜1440）。 */
  slotMaxTimeMinutes: number;
  /**
   * 主軸（表示タイムゾーン）と追加軸（{@link CalendarOptions.timeAxisZones}）を
   * 合わせた時間軸の配列。先頭が主軸（`slots` と同内容）、以降は
   * `timeAxisZones` の指定順。`timeAxisZones` 未指定時は主軸のみの 1 要素配列になる。
   *
   * 追加軸のラベルは表示範囲の最初の日（週全体で共有する 1 組の値）を基準に算出するため、
   * `viewType: 'week'` かつ追加軸のタイムゾーンで表示範囲の途中に DST 切替がある場合、
   * 切替後の日については実際のオフセットとずれる（既定の `TimeGridView` が描画する
   * 単一の軸列に対応するための制約）。日ごとに正しいオフセットが必要な場合は
   * {@link TimeGridDay.timeAxes}（各日自身の 0:00 を基準に個別算出）を使う。
   */
  timeAxes: readonly TimeAxis[];
  /**
   * 現在時刻線の位置。表示範囲内に「今日」がない場合、または現在時刻が
   * 表示時間帯（`slotMinTimeMinutes`〜`slotMaxTimeMinutes`）の外にある場合は `null`。
   */
  nowIndicator: {
    /** 今日の列の `key`（`'YYYY-MM-DD'`）。 */
    dayKey: string;
    /** その日の 0:00 からの分。 */
    minutes: number;
  } | null;
  /**
   * 表示範囲の ISO 8601 週番号（表示タイムゾーン基準）。算出方法は
   * {@link MonthWeek.weekNumber} と同じ（週内の木曜日を基準にするため
   * {@link CalendarOptions.weekStartsOn} の値によらない）。
   * `viewType: 'day'`、または {@link CalendarOptions.showWeekNumbers} が
   * `false`（既定）のときは `null`。
   */
  weekNumber: number | null;
}

/** リストビューの 1 日分。予定のある日のみ生成される。 */
export interface ListDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /** その日に発生する予定（開始時刻順。終日イベントが先頭）。 */
  occurrences: readonly EventOccurrence[];
}

/** リストビューのビューモデル。 */
export interface ListViewModel {
  type: 'list';
  /** 予定のある日の配列（日付順）。 */
  days: readonly ListDay[];
  /** 表示範囲内に予定が 1 件もないか。 */
  isEmpty: boolean;
}

/** 年ビューのミニ月グリッドの 1 日分。 */
export interface YearDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 表示中の月に属する日かどうか（前後月の日付は `false`）。 */
  inCurrentMonth: boolean;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /**
   * その日に発生する予定の件数。
   * 複数日にまたがるオカレンスは覆う各日にカウントされる。
   * 前後月の日付（`inCurrentMonth: false`）は常に `0`。
   */
  eventCount: number;
}

/** 年ビューの 1 ヶ月分（ミニ月グリッド）。 */
export interface YearMonth {
  /** 月初の絶対時刻（表示タイムゾーンベース）。 */
  anchor: Date;
  /** `'YYYY-MM'` 形式のキー。 */
  key: string;
  /** 週の配列（4〜6 週、各週は 7 日）。 */
  weeks: readonly (readonly YearDay[])[];
}

/** 年ビューのビューモデル。 */
export interface YearViewModel {
  type: 'year';
  /** 表示対象年の 1 月 1 日（表示タイムゾーンベース）。 */
  anchor: Date;
  /** 12 ヶ月分（1 月〜12 月）。 */
  months: readonly YearMonth[];
  /** 曜日ヘッダー（週開始曜日の設定順）。全ミニ月グリッド共通。 */
  weekdays: readonly Weekday[];
}

/** 複数月ビューの 1 ヶ月分。 */
export interface MultiMonthMonth {
  /** 月初の絶対時刻（表示タイムゾーンベース）。 */
  anchor: Date;
  /** `'YYYY-MM'` 形式のキー。 */
  key: string;
  /**
   * 週の配列（4〜6 週）。月ビューの {@link MonthWeek} と同じ構造だが、
   * 前後月の日付セルにはセグメントを配置しない（帯は月本体にクランプされ、
   * 月境界をまたぐ予定は `continuesBefore` / `continuesAfter` で示される）。
   */
  weeks: readonly MonthWeek[];
}

/** 複数月ビューのビューモデル。 */
export interface MultiMonthViewModel {
  type: 'multiMonth';
  /** 先頭月の 1 日（表示タイムゾーンベース）。 */
  anchor: Date;
  /** {@link CalendarOptions.multiMonthCount} ヶ月分（表示順）。 */
  months: readonly MultiMonthMonth[];
  /** 曜日ヘッダー（週開始曜日の設定順）。全月共通。 */
  weekdays: readonly Weekday[];
}

/** リソースビューの 1 列分（1 リソース × 1 日）。 */
export interface ResourceColumn {
  /** 対応するリソース。未割り当てレーンは `null`。 */
  resource: CalendarResource | null;
  /**
   * 列を一意に識別するキー。表示日数が 1 の場合、リソース列は `` `r:${resource.id}` ``、
   * 未割り当て列は `'unassigned'`（判別子付きの形式にすることで、
   * `'unassigned'` という ID のリソースと衝突しない）。
   * 表示日数が 2 以上（{@link CalendarOptions.resourceViewDays}）の場合は
   * 日付キーを付けた `` `r:${resource.id}@YYYY-MM-DD` `` / `` `unassigned@YYYY-MM-DD` `` になる。
   */
  key: string;
  /** この列が表す日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** この列が表す日の `'YYYY-MM-DD'` キー。 */
  dayKey: string;
  /** この列が表す日が今日かどうか。 */
  isToday: boolean;
  /** この列が表す日の {@link ResourceViewModel.days} 内でのインデックス。 */
  dayIndex: number;
  /** この列に配置された時間指定イベント（週/日ビューと同じ配置計算）。 */
  items: readonly PositionedOccurrence[];
  /**
   * この列の終日イベント（開始昇順 → 長い順 → キー辞書順。レーン = 配列順に縦積み）。
   * 列 = 1 日のため帯の水平スパンは常に 1 で、レーン割当は単純な縦積みでよい。
   * {@link CalendarOptions.allDayMaxEvents} 指定時は先頭 `allDayMaxEvents` 件に
   * 制限され、残りは {@link ResourceColumn.hiddenAllDayItems} に入る。
   */
  allDayItems: readonly EventOccurrence[];
  /**
   * この列の終日行で「+N 件」に集約された非表示の終日イベント数
   * （{@link ResourceColumn.hiddenAllDayItems} の件数と同数）。
   * {@link CalendarOptions.allDayMaxEvents} 未指定時は常に `0`。
   */
  allDayOverflowCount: number;
  /**
   * あふれ（{@link CalendarOptions.allDayMaxEvents} 超過）により非表示になった
   * この列の終日イベント一覧（`allDayItems` と同じ並び順の続き）。
   * 「+N 件」のポップオーバー等から参照できるようにする、月ビューの
   * `hiddenOccurrencesAt` と同じ思想の一覧。`allDayMaxEvents` 未指定時は空配列。
   */
  hiddenAllDayItems: readonly EventOccurrence[];
  /**
   * ツリー内の深さ（0 起点）。{@link CalendarResource.parentId} を使わない場合・
   * 未割り当て列は常に `0`（{@link TimelineRow.depth} と同じ規則）。
   */
  depth: number;
  /**
   * 子リソースを持つか。`true` のときのみ折りたたみ可能（トグルボタンの描画対象）。
   * {@link CalendarResource.parentId} を使わない場合・未割り当て列は常に `false`。
   */
  hasChildren: boolean;
  /**
   * 折りたたみ状態（{@link CalendarState.collapsedResourceIds} に基づく）。
   * `hasChildren` が `false` のときは常に `false`。
   */
  collapsed: boolean;
}

/**
 * リソースビューの列グループ見出し行の 1 セル分（{@link ResourceViewModel.columnGroupRows}）。
 *
 * 親リソースのグループセル（`resource` 非 `null`）は、その親自身の列と可視の
 * 子孫の列を覆う。どのグループにも属さない列の区間（フラットなリソースの列・
 * 未割り当て列）はスペーサーセル（`resource: null`）で覆われ、行全体で
 * {@link ResourceViewModel.columns} の全列を隙間なく覆う。
 */
export interface ResourceColumnGroupCell {
  /** グループの親リソース。グループに属さない区間のスペーサーは `null`。 */
  resource: CalendarResource | null;
  /**
   * セルを一意に識別するキー。グループセルは `` `r:${resource.id}` ``、
   * スペーサーは `` `gap:${startColumnIndex}` ``。
   */
  key: string;
  /** このセルが覆う先頭の列の {@link ResourceViewModel.columns} 内でのインデックス。 */
  startColumnIndex: number;
  /** このセルが覆う列数（複数日表示では日数分に広がる）。 */
  columnCount: number;
  /**
   * グループの折りたたみ状態（{@link CalendarState.collapsedResourceIds} に基づく）。
   * 折りたたみ中のグループセルは親自身の列だけを覆う。スペーサーは常に `false`。
   */
  collapsed: boolean;
  /** この行の深さ（0 起点。{@link ResourceColumn.depth} と同じ座標系）。 */
  depth: number;
}

/** リソースビューの表示日 1 日分のメタデータ。 */
export interface ResourceViewDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /**
   * {@link ResourceViewModel.slots} と同じ並びで、各スロットがこの日の曜日基準で
   * {@link CalendarOptions.businessHours} の営業時間内かどうかを示す。
   * `businessHours` 未指定時はすべて `isBusinessHours: false`。
   */
  businessHourSlots: readonly BusinessHourSlot[];
  /**
   * この日自身の 0:00 を基準に算出した主軸＋追加軸（{@link CalendarOptions.timeAxisZones}）の
   * 時間軸配列。{@link ResourceViewModel.timeAxes}（表示範囲の先頭日を基準にした、
   * 全列で共有する 1 組の値）とは異なり、こちらは日ごとに個別計算されるため、
   * 追加軸のタイムゾーンで表示範囲の途中に DST 切替がある場合でも、切替後の日の
   * ラベルが正しいオフセットになる（{@link TimeGridDay.timeAxes} と同じ意味論）。
   * `timeAxisZones` 未指定時は主軸のみの 1 要素配列。
   */
  timeAxes: readonly TimeAxis[];
}

/** リソースビューのビューモデル。 */
export interface ResourceViewModel {
  type: 'resource';
  /** 表示範囲の先頭日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示範囲の先頭日の `'YYYY-MM-DD'` キー。 */
  dateKey: string;
  /** 表示範囲の先頭日が今日かどうか。列ごとの判定は {@link ResourceColumn.isToday} を使う。 */
  isToday: boolean;
  /**
   * 表示日の一覧（{@link CalendarOptions.resourceViewDays} 日分、昇順）。
   * 既定（`resourceViewDays: 1`）では先頭日 1 件のみ。
   */
  days: readonly ResourceViewDay[];
  /**
   * リソース列（リソース × 日の直積。リソースは {@link CalendarResource.parentId} による
   * ツリー順（深さ優先の行き掛け順。`parentId` 未使用時は
   * {@link CalendarOptions.resources} の並び順そのまま）で、折りたたみ中の親の
   * 子孫は除外される。各リソースの中に表示日が昇順で並ぶ。
   * {@link CalendarOptions.unassignedLane} の規則で末尾に未割り当て列（の日別の並び）が
   * 付くことがある）。
   */
  columns: readonly ResourceColumn[];
  /**
   * 列グループ見出しの行（深さの浅い順）。親リソースのグループセルが親自身と
   * 可視の子孫の列を覆い、どのグループにも属さない列はスペーサーセルで覆われる
   * （各行は {@link ResourceViewModel.columns} の全列を隙間なく覆う）。
   * {@link CalendarResource.parentId} を使わない（子を持つリソースがない）場合は
   * 空配列。
   */
  columnGroupRows: readonly (readonly ResourceColumnGroupCell[])[];
  /** 列が 1 つもないか（リソース未設定かつ未割り当て列も生成されない場合）。 */
  isEmpty: boolean;
  /**
   * 時間軸の目盛り（{@link CalendarOptions.slotMinutes} 間隔）。
   * {@link CalendarOptions.slotMinTime}/{@link CalendarOptions.slotMaxTime} で
   * 表示時間帯を制限している場合、その範囲内のみの目盛りになる。
   */
  slots: readonly TimeSlot[];
  /** {@link CalendarOptions.slotMinTime} を分に変換した値（0〜1439）。 */
  slotMinTimeMinutes: number;
  /** {@link CalendarOptions.slotMaxTime} を分に変換した値（1〜1440）。 */
  slotMaxTimeMinutes: number;
  /**
   * 主軸（表示タイムゾーン）と追加軸（{@link CalendarOptions.timeAxisZones}）を
   * 合わせた時間軸の配列（{@link TimeGridViewModel.timeAxes} と同じ意味論）。表示範囲の
   * 先頭日を基準に算出し、全列で共有する 1 組の値。日ごとに正確な値が必要な場合は
   * {@link ResourceViewDay.timeAxes} を使う。`timeAxisZones` 未指定時は主軸のみの
   * 1 要素配列になる。
   */
  timeAxes: readonly TimeAxis[];
  /**
   * 現在時刻線の位置（その日の 0:00 からの分）。表示範囲に今日が含まれない場合、
   * または現在時刻が表示時間帯（`slotMinTimeMinutes`〜`slotMaxTimeMinutes`）の外にある
   * 場合は `null`。描画対象の列は {@link ResourceColumn.isToday} で判定する。
   */
  nowIndicatorMinutes: number | null;
  /**
   * 先頭日の営業時間内フラグ（{@link ResourceViewDay.businessHourSlots} の先頭日分と
   * 同じ配列参照。週/日ビューの `TimeGridDay.businessHourSlots` と同じ規則）。
   * 日ごとの判定は {@link ResourceViewModel.days} の各要素を使う。
   * `businessHours` 未指定時はすべて `isBusinessHours: false`。
   */
  businessHourSlots: readonly BusinessHourSlot[];
}

/**
 * タイムラインビューの横軸のズーム粒度。
 *
 * - `hour` — 時刻目盛り（{@link CalendarOptions.slotMinutes} 間隔）
 * - `day` — 日単位。時刻目盛りは表示しない
 * - `week` — 週単位のグループ見出し＋日番号の目盛り
 * - `month` — 月単位のグループ見出し＋日番号の目盛り
 */
export type TimelineScale = 'hour' | 'day' | 'week' | 'month';

/** タイムラインの時間軸の目盛り 1 つ分。 */
export interface TimelineSlot {
  /**
   * 表示分（範囲先頭からの分。全日を等幅 1440 分として扱う座標系）。
   * 既存の {@link TimeSlot} は「その日の 0:00 からの分」という日内前提の型のため、
   * 複数日を連結するタイムラインでは別型として定義する。
   */
  minutes: number;
  /** 属する表示日の `'YYYY-MM-DD'` キー。 */
  dayKey: string;
  /** 表示ラベル（日内の時刻。例: `'09:00'`）。 */
  label: string;
}

/** タイムラインに配置された帯。 */
export interface TimelineItem {
  /** 対応するオカレンス。 */
  occurrence: EventOccurrence;
  /** 表示開始（表示分。範囲外から続く場合はクランプ済み）。 */
  startMinutes: number;
  /** 表示終了（表示分、排他。範囲外へ続く場合はクランプ済み）。 */
  endMinutes: number;
  /** 縦方向のレーン番号（行内 0 起点）。同じレーンの帯同士は重ならない。 */
  lane: number;
  /**
   * {@link CalendarOptions.timelineMaxLanes} のあふれにより非表示にすべきか。
   * `true` の帯は行末の「+N 件」バッジに集約される（{@link TimelineRow.overflowCount}）。
   * `timelineMaxLanes` 未指定時は常に `false`。
   */
  hidden: boolean;
  /** オカレンスが表示範囲より前から続いているか。 */
  continuesBefore: boolean;
  /** オカレンスが表示範囲より後に続くか。 */
  continuesAfter: boolean;
}

/** タイムラインの 1 日分（日ヘッダー用）。 */
export interface TimelineDay {
  /** その日の開始時刻（表示タイムゾーンにおける 0:00 の絶対時刻）。 */
  date: Date;
  /** 表示タイムゾーンにおける `'YYYY-MM-DD'` 形式のキー。 */
  key: string;
  /** 今日かどうか（表示タイムゾーン基準）。 */
  isToday: boolean;
  /** 曜日（表示タイムゾーン基準）。 */
  weekday: Weekday;
}

/** タイムラインの 1 行分（1 リソース）。 */
export interface TimelineRow {
  /** 対応するリソース。未割り当て行は `null`。 */
  resource: CalendarResource | null;
  /** 行キー（{@link ResourceColumn.key} と同じ `r:${id}` / `'unassigned'` 形式）。 */
  key: string;
  /**
   * この行の帯（終日・時間指定の区別なく同じレーン空間に配置。表示分の開始昇順）。
   * {@link CalendarOptions.timelineMaxLanes} のあふれで `hidden: true` になった帯も含む
   * （非表示の描画要否は `hidden` を見て判断する。{@link EventSegment} と同じ規則）。
   */
  items: readonly TimelineItem[];
  /** この行の表示レーン数（あふれで非表示になった帯のレーンは含まない。0 件なら 0）。 */
  laneCount: number;
  /**
   * {@link CalendarOptions.timelineMaxLanes} のあふれにより非表示になった帯の数。
   * 未指定・非超過なら `0`。
   */
  overflowCount: number;
  /**
   * あふれにより非表示になった帯のオカレンス一覧（表示分の開始昇順）。
   * 「+N 件」バッジのカスタム描画（`renderRowHeader` 等）から参照できるようにする、
   * 月ビューの `hiddenOccurrencesAt` と同じ思想の一覧（`overflowCount` 件と同数）。
   */
  hiddenItems: readonly EventOccurrence[];
  /**
   * ツリー内の深さ（0 起点）。{@link CalendarResource.parentId} を使わない場合・
   * 未割り当て行は常に `0`。
   */
  depth: number;
  /**
   * 子リソースを持つか。`true` のときのみ折りたたみ可能（トグルボタンの描画対象）。
   * {@link CalendarResource.parentId} を使わない場合・未割り当て行は常に `false`。
   */
  hasChildren: boolean;
  /**
   * 折りたたみ状態（{@link CalendarState.collapsedResourceIds} に基づく）。
   * `hasChildren` が `false` のときは常に `false`。
   */
  collapsed: boolean;
}

/**
 * タイムラインのヘッダー上段グループ（{@link TimelineViewModel.headerGroups}）。
 *
 * {@link CalendarOptions.timelineScale} が `'week'` または `'month'` のときのみ生成される。
 */
export interface TimelineHeaderGroup {
  /** グループの開始（表示タイムゾーンの 0:00。表示範囲でクランプ済み）。 */
  start: Date;
  /** グループの終了（排他。表示範囲でクランプ済み）。 */
  end: Date;
  /** React の `key` 等に使う一意なキー（`start` の `'YYYY-MM-DD'`）。 */
  key: string;
  /** グループの表示分の開始（{@link TimelineItem.startMinutes} と同じ座標系）。 */
  startMinutes: number;
  /** グループの表示分の終了（排他）。 */
  endMinutes: number;
  /** グループが「今日」を含むか。 */
  containsToday: boolean;
}

/** タイムラインビューのビューモデル。 */
export interface TimelineViewModel {
  type: 'timeline';
  /** 表示日（{@link CalendarOptions.timelineDays} 日の連続並び。`hiddenWeekdays` は適用しない）。 */
  days: readonly TimelineDay[];
  /** 時間軸の目盛り（全表示日分を連結）。 */
  slots: readonly TimelineSlot[];
  /**
   * 行（{@link CalendarOptions.resources} の並び順。
   * {@link CalendarOptions.unassignedLane} の規則で末尾に未割り当て行が付くことがある）。
   */
  rows: readonly TimelineRow[];
  /** 行が 1 つもないか（リソース未設定かつ未割り当て行も生成されない場合）。 */
  isEmpty: boolean;
  /** 表示分の総量（`days.length × 1440`。常に正）。横幅スケールの分母。 */
  totalMinutes: number;
  /** 現在時刻線の位置（表示分）。表示範囲に「今」がなければ `null`。 */
  nowIndicatorMinutes: number | null;
  /**
   * {@link CalendarOptions.businessHours} を表示分座標系（範囲先頭からの分。
   * {@link TimelineItem.startMinutes} と同じ座標系）へ変換した区間一覧。
   * 各表示日について該当曜日のルールを日オフセット付きで変換し、開始分昇順に
   * ソート、隣接・重複する区間はマージ済み（複数ルールが同一区間を指しても
   * 重複した帯を描画しない）。`businessHours` 未指定時は `[]`。
   */
  businessHourRanges: readonly BusinessHourRange[];
  /** 適用中のズーム粒度（{@link CalendarOptions.timelineScale}）。 */
  scale: TimelineScale;
  /**
   * ヘッダー上段のグループ（週/月の見出し）。
   * `scale` が `'week'` または `'month'` のときのみ配列、それ以外（`'hour'`/`'day'`）は `null`
   * （`days` をそのままヘッダーに使うため）。
   */
  headerGroups: readonly TimelineHeaderGroup[] | null;
}

/** 現在のビューに対応するビューモデル。 */
export type CalendarViewModel =
  | MonthViewModel
  | TimeGridViewModel
  | ListViewModel
  | YearViewModel
  | MultiMonthViewModel
  | ResourceViewModel
  | TimelineViewModel;

// ---------------------------------------------------------------------------
// カレンダーの状態とオプション
// ---------------------------------------------------------------------------

/**
 * ドラッグ操作のプレビュー状態。
 *
 * ドラッグによる予定の作成・移動・リサイズの間、確定前の範囲を
 * ハイライト表示するために使用する。
 */
export interface DragPreview {
  /** 操作の種類。 */
  kind: 'create' | 'move' | 'resize';
  /** 移動・リサイズの対象となるオカレンスのキー。作成時は `null`。 */
  occurrenceKey: string | null;
  /** プレビュー中の日時範囲。 */
  range: DateRange;
  /** 終日（帯）としてのプレビューか。 */
  allDay: boolean;
  /**
   * プレビューの描画先レーンのリソース ID。リソース/タイムラインビューでの
   * 操作時のみ設定される（`null` は未割り当てレーン）。既存ビューでは常に省略。
   */
  resourceId?: string | null;
  /**
   * このプレビューが宣言的制約（{@link CalendarOptions.eventOverlap} /
   * {@link CalendarOptions.eventConstraint}）に違反しているか。省略時（`undefined`）は
   * 違反していない（`false`）と同義。
   */
  invalid?: boolean;
}

/** カレンダーの内部状態のスナップショット。 */
export interface CalendarState {
  /** 現在のビュー。 */
  view: CalendarViewType;
  /** 表示の基準日（アンカー日、絶対時刻）。 */
  currentDate: Date;
  /** 表示タイムゾーン。 */
  timeZone: TimeZoneId;
  /** すべてのソースイベント。 */
  events: readonly CalendarEvent[];
  /** すべてのリソース（表示順）。 */
  resources: readonly CalendarResource[];
  /** ドラッグ操作のプレビュー。操作中でなければ `null`。 */
  dragPreview: DragPreview | null;
  /**
   * 折りたたみ中のリソース ID の集合（リソース/タイムラインビューが参照）。
   * {@link CalendarApi.toggleResourceCollapsed} で変更する。
   */
  collapsedResourceIds: ReadonlySet<string>;
  /** 解決済みのオプション（既定値適用後）。 */
  options: ResolvedCalendarOptions;
}

/**
 * カレンダー作成時のオプション。
 * すべて省略可能で、省略時は {@link ResolvedCalendarOptions} に記載の既定値が使われる。
 */
export interface CalendarOptions {
  /**
   * 初期表示日。既定は現在日時。
   * **作成時のみ有効**。作成後に基準日を変更するには
   * {@link CalendarApi.goTo} / {@link CalendarApi.today} を使う。
   */
  initialDate?: Date;
  /**
   * 初期ビュー。既定は `'month'`。
   * **作成時のみ有効**。作成後にビューを変更するには {@link CalendarApi.setView} を使う。
   */
  initialView?: CalendarViewType;
  /**
   * 初期イベント。既定は `[]`。
   *
   * 渡した配列・各イベントオブジェクトは、カレンダーに渡した後は変更しないこと
   * （変更してもカレンダー内部の状態には反映されず、表示との食い違いを招く）。
   * 動的に変更するには {@link CalendarApi.setEvents} を使う。
   */
  events?: readonly CalendarEvent[];
  /**
   * 初期リソース（会議室・担当者など、予定の割当先）。既定は `[]`。
   * `events` と同様に状態の初期値であり、渡した配列・各リソースオブジェクトは
   * カレンダーに渡した後は変更しないこと。作成後の変更には
   * {@link CalendarApi.setResources} を使う。
   */
  resources?: readonly CalendarResource[];
  /**
   * 初期状態で折りたたむリソース ID（{@link CalendarResource.parentId} で子を持つ
   * リソースのみ意味を持つ）。既定は `[]`。
   * **作成時のみ有効**。作成後の変更には {@link CalendarApi.toggleResourceCollapsed} を使う。
   */
  initialCollapsedResourceIds?: readonly string[];
  /**
   * 表示タイムゾーン。既定は実行環境のローカルタイムゾーン。
   * {@link CalendarApi.setTimeZone} で後から変更できる。
   */
  timeZone?: TimeZoneId;
  /** 週の開始曜日。既定は `0`（日曜日）。 */
  weekStartsOn?: Weekday;
  /** 月ビューで 1 日に表示する最大イベント数。超過分は「+N 件」に集約。既定は `4`。 */
  dayMaxEvents?: number;
  /**
   * 週/日ビュー・リソースビューの終日行に表示する最大イベント数（opt-in）。
   * 省略時は無制限。
   *
   * 指定すると、週/日ビューでは終日行のレーン数がこの値までに制限され、超過した
   * セグメントは非表示（{@link EventSegment.hidden}）になり、該当日の
   * 「+N 件」ボタン（`data-koyomi="allday-overflow"`）に集約される
   * （{@link TimeGridDay.allDayOverflowCount}）。リソースビューでは各列の
   * {@link ResourceColumn.allDayItems} が先頭この値までに制限され、残りは
   * {@link ResourceColumn.hiddenAllDayItems} / {@link ResourceColumn.allDayOverflowCount}
   * に入る。終日行の高さは表示レーン数（超過分を含まない）に追従する。
   * 0 以下・非有限は `1` へ、小数は切り捨てて 1 以上の整数へ正規化される。
   */
  allDayMaxEvents?: number;
  /** ドラッグ操作のスナップ間隔（分）。既定は `15`。 */
  snapMinutes?: number;
  /** 時間グリッドの目盛り間隔（分）。既定は `60`。 */
  slotMinutes?: number;
  /**
   * 週/日ビュー（時間グリッド）の時間軸に並べる追加のタイムゾーン
   * （Google カレンダーのセカンダリタイムゾーン相当）。既定は `[]`（主軸のみ）。
   * 各要素は {@link CalendarOptions.timeZone} と同様に有効な IANA タイムゾーン ID
   * である必要があり、不正な値を含む場合は `Error` になる。
   */
  timeAxisZones?: readonly TimeZoneId[];
  /** 時間指定イベントの既定の長さ（分）。`end` 省略時に使用。既定は `60`。 */
  defaultEventMinutes?: number;
  /** リストビューが表示する日数。既定は `30`。 */
  listDays?: number;
  /**
   * 複数月ビューが表示する月数。既定は `3`（四半期）。
   * `next()` / `prev()` の移動単位にもなる。
   * `1` も指定できるが、前後月の日付セルに予定を表示しない点で
   * 月ビューの代替にはならない（月ビューは前後月の日付にも帯を描く）。
   */
  multiMonthCount?: number;
  /**
   * タイムラインビューが表示する日数。既定は `1`。
   * `next()` / `prev()` の移動単位にもなる。
   */
  timelineDays?: number;
  /**
   * タイムラインビューの行内に表示する最大レーン数（opt-in）。省略時は無制限。
   *
   * 指定すると、行内で時間が重なる帯を積んだ結果このレーン数を超える帯は
   * 非表示になり、行末の「+N 件」バッジ（`data-koyomi="timeline-overflow"`）に
   * 集約される（{@link TimelineRow.overflowCount} / {@link TimelineRow.hiddenItems}）。
   * 行の高さは表示レーン数（超過分を含まない）に追従する。
   * 0 以下・非有限は `1` へ、小数は切り捨てて 1 以上の整数へ正規化される。
   */
  timelineMaxLanes?: number;
  /**
   * リソースビューが表示する日数。既定は `1`。
   * `2` 以上を指定すると、列がリソース × 日の直積になる
   * （リソースごとに日を昇順で並べるグルーピング順）。
   * `next()` / `prev()` の移動単位にもなる。
   * 0 以下・非有限は `1` へ、小数は切り捨てて 1 以上の整数へ正規化される。
   */
  resourceViewDays?: number;
  /**
   * タイムラインビューの横軸のズーム粒度。既定は `'hour'`。
   *
   * - `'hour'`  — 時刻目盛り（`slotMinutes` 間隔）。既存の挙動と完全に同一
   * - `'day'`   — 日単位。時刻目盛りは表示しない
   * - `'week'`  — 週単位のグループ見出し＋日番号の目盛り
   * - `'month'` — 月単位のグループ見出し＋日番号の目盛り
   *
   * `next()` / `prev()` の移動単位は {@link CalendarOptions.timelineDays} のみで決まり、
   * この値には連動しない。
   */
  timelineScale?: TimelineScale;
  /**
   * リソース/タイムラインビューの未割り当てレーン（`resourceId` を持たない予定の
   * 表示先）の生成規則。既定は `'auto'`。
   *
   * - `'auto'` — 対象範囲に該当オカレンスがある場合のみ末尾に生成する
   * - `'always'` — 常に生成する。「予定をリソースから外して未割り当てへ戻す」
   *   D&D を運用する場合はこちらを使う（`'auto'` では未割り当てオカレンスが
   *   1 件もないときドロップ先が存在しない）
   */
  unassignedLane?: 'auto' | 'always';
  /** 曜日・時刻ラベルのロケール。既定は `'ja'`。 */
  locale?: string;
  /**
   * 非表示にする曜日。月・週ビューの列から除外される
   * （例: `[0, 6]` で週末を隠す）。既定は `[]`（すべて表示）。
   * 7 曜日すべてを指定した場合は無効な設定として無視される。
   */
  hiddenWeekdays?: readonly Weekday[];
  /**
   * 月ビューの週行・週ビューのヘッダーに ISO 8601 週番号を表示するか。既定は `false`。
   * `true` にすると、`MonthWeek.weekNumber` / `TimeGridViewModel.weekNumber` に値が入り、
   * 対応する DOM 要素に `data-koyomi-week-number` 属性が付く
   * （詳細は [ビュー: 週番号](./views.md#週番号showweeknumbers) を参照）。
   */
  showWeekNumbers?: boolean;
  /**
   * 週/日ビュー（時間グリッド）の営業時間の指定。既定は `[]`（無効）。
   * 指定した曜日・時間帯のスロットに `data-koyomi-business-hours` 属性が付き、
   * デフォルトテーマでは控えめな背景色でハイライトされる
   * （詳細は [ビュー: 営業時間](./views.md#営業時間businesshours) を参照）。
   */
  businessHours?: readonly BusinessHoursRule[];
  /**
   * イベントの重なりを許可するかどうかの既定値。既定は `true`（制約なし、現状維持）。
   *
   * `false` にすると、移動・リサイズ・作成の結果が既存イベントと重なる操作は
   * 適用されない（対象は同一レーン。リソース/タイムラインビューは割当先レーン。
   * `resourceIds` で複数リソースに割り当てられている予定は割当先の各レーンで
   * ブロッカーになる。それ以外のビューはレーン区分なしで表示中の全オカレンスが
   * 対象）。時間指定・終日は
   * 絶対時刻の区間 `[start, end)` で統一的に比較する（終日イベントも日単位の絶対区間
   * として扱う）。
   *
   * 判定は「動かしている側」と「重ねられる側」の双方の実効値（イベント個別の
   * {@link CalendarEvent.overlap} が優先、省略時はこの値）を見て、どちらかが `false`
   * なら重なりを拒否する（新規作成・外部ドラッグでは動かしている側の個別設定が
   * 存在しないため、この値がそのまま動かしている側の値として使われる）。
   */
  eventOverlap?: boolean;
  /**
   * イベントのドロップ先を制限する既定値。既定は未指定（制約なし）。
   *
   * `'businessHours'` を指定すると {@link CalendarOptions.businessHours} の範囲内にのみ
   * ドロップを許可する。{@link BusinessHoursRule} の配列を渡すと独自の範囲を指定できる
   * （`businessHours` と同形式）。**終日イベントには適用されない**（時間帯の制約は
   * 時間指定イベントのみが対象）。イベント個別の {@link CalendarEvent.constraint} が
   * 指定されている場合はそちらが優先される。
   */
  eventConstraint?: 'businessHours' | readonly BusinessHoursRule[];
  /**
   * 週/日ビュー・リソースビューで表示する時間帯の開始（`'HH:mm'` 形式）。既定は `'00:00'`。
   * `slotMaxTime` より前である必要がある（{@link CalendarOptions.slotMaxTime} を参照）。
   */
  slotMinTime?: string;
  /**
   * 週/日ビュー・リソースビューで表示する時間帯の終了（`'HH:mm'` 形式、排他的）。
   * 既定は `'24:00'`。`'24:00'` も指定できる（1 日の終わりを表す特例）。
   * `slotMinTime` より後である必要がある。
   */
  slotMaxTime?: string;
  /**
   * 現在時刻を返す関数。「今日」の判定と現在時刻線に使用する。
   * テストでの時刻固定に利用できる。既定は `() => new Date()`。
   */
  now?: () => Date;
  /**
   * イベント一覧が変更されたときに呼ばれるコールバック。
   * 外部ストアと同期する場合に使用する。
   */
  onEventsChange?: (events: readonly CalendarEvent[]) => void;
  /**
   * 表示ビュー・基準日・表示範囲のいずれかが変わったときに呼ばれるコールバック
   * （FullCalendar の `datesSet` 相当）。作成直後（初期化時）にも 1 回発火する。
   *
   * イベント・リソースの変更や `refresh` など、ビュー・基準日・表示範囲に
   * 影響しない更新では発火しない。表示範囲はイベント展開に使っているものと
   * 同じ計算（{@link CalendarApi.getVisibleRange}）を再利用する。
   */
  onRangeChange?: (info: CalendarRangeChangeInfo) => void;
}

/**
 * {@link CalendarApi.updateOptions} に渡すパッチの型。
 *
 * `initialView` / `initialDate` / `initialCollapsedResourceIds` を除く
 * {@link CalendarOptions} のフィールドを部分的に指定できる。`onEventsChange` /
 * `onRangeChange` / `eventConstraint` / `allDayMaxEvents` / `timelineMaxLanes` は
 * `null` を渡すことで「登録済みのコールバックの解除」「配置制約の解除」
 * 「上限の解除（無制限へ戻す）」ができる（フィールド自体を省略した場合は
 * 「変更しない」、`null` を渡した場合は「解除する」の意味になる）。
 */
export type CalendarOptionsPatch = Partial<
  Omit<
    CalendarOptions,
    | 'initialView'
    | 'initialDate'
    | 'initialCollapsedResourceIds'
    | 'onEventsChange'
    | 'onRangeChange'
    | 'eventConstraint'
    | 'allDayMaxEvents'
    | 'timelineMaxLanes'
  >
> & {
  /**
   * 終日行に表示する最大件数（{@link CalendarOptions.allDayMaxEvents}）。
   * `null` を渡すと上限を解除する（無制限に戻す）。
   */
  allDayMaxEvents?: number | null;
  /**
   * タイムラインビューの行内に表示する最大レーン数（{@link CalendarOptions.timelineMaxLanes}）。
   * `null` を渡すと上限を解除する（無制限に戻す）。
   */
  timelineMaxLanes?: number | null;
  /**
   * イベントのドロップ先を制限する既定値（{@link CalendarOptions.eventConstraint}）。
   * `null` を渡すと設定済みの配置制約を解除する（制約なしに戻す）。
   */
  eventConstraint?: CalendarOptions['eventConstraint'] | null;
  /**
   * イベント一覧が変更されたときに呼ばれるコールバック。
   * `null` を渡すと登録済みのコールバックを解除する。
   */
  onEventsChange?: CalendarOptions['onEventsChange'] | null;
  /**
   * 表示ビュー・基準日・表示範囲のいずれかが変わったときに呼ばれるコールバック。
   * `null` を渡すと登録済みのコールバックを解除する。
   */
  onRangeChange?: CalendarOptions['onRangeChange'] | null;
};

/**
 * {@link CalendarOptions.onRangeChange} に渡される、変更後のビュー・基準日・表示範囲。
 */
export interface CalendarRangeChangeInfo {
  /** 変更後のビュー。 */
  view: CalendarViewType;
  /** 変更後の基準日。 */
  currentDate: Date;
  /** 変更後の表示範囲の開始（{@link CalendarApi.getVisibleRange} と同じ、`end` 排他）。 */
  rangeStart: Date;
  /** 変更後の表示範囲の終了（排他）。 */
  rangeEnd: Date;
}

/** 既定値が適用された解決済みオプション。 */
export interface ResolvedCalendarOptions {
  /** 週の開始曜日。 */
  weekStartsOn: Weekday;
  /** 月ビューで 1 日に表示する最大イベント数。 */
  dayMaxEvents: number;
  /** 週/日ビュー・リソースビューの終日行に表示する最大イベント数。無制限は `null`。 */
  allDayMaxEvents: number | null;
  /** ドラッグ操作のスナップ間隔（分）。 */
  snapMinutes: number;
  /** 時間グリッドの目盛り間隔（分）。 */
  slotMinutes: number;
  /** 週/日ビューの時間軸に並べる追加のタイムゾーン。 */
  timeAxisZones: readonly TimeZoneId[];
  /** 時間指定イベントの既定の長さ（分）。 */
  defaultEventMinutes: number;
  /** リストビューが表示する日数。 */
  listDays: number;
  /** 複数月ビューが表示する月数。 */
  multiMonthCount: number;
  /** タイムラインビューが表示する日数。 */
  timelineDays: number;
  /** タイムラインビューの行内に表示する最大レーン数。無制限は `null`。 */
  timelineMaxLanes: number | null;
  /** リソースビューが表示する日数。 */
  resourceViewDays: number;
  /** タイムラインビューの横軸のズーム粒度。 */
  timelineScale: TimelineScale;
  /** 未割り当てレーンの生成規則。 */
  unassignedLane: 'auto' | 'always';
  /** ロケール。 */
  locale: string;
  /** 非表示にする曜日。 */
  hiddenWeekdays: readonly Weekday[];
  /** 週番号を表示するか。 */
  showWeekNumbers: boolean;
  /** 営業時間の指定。 */
  businessHours: readonly BusinessHoursRule[];
  /** イベントの重なりを許可するかどうかの既定値。 */
  eventOverlap: boolean;
  /** イベントのドロップ先を制限する既定値。未指定（制約なし）は `null`。 */
  eventConstraint: 'businessHours' | readonly BusinessHoursRule[] | null;
  /** 表示する時間帯の開始（`'HH:mm'` 形式）。 */
  slotMinTime: string;
  /** 表示する時間帯の終了（`'HH:mm'` 形式、排他的。`'24:00'` も可）。 */
  slotMaxTime: string;
  /** 現在時刻プロバイダ。 */
  now: () => Date;
}

/**
 * 新規イベント作成の入力。`id` は省略可能（省略時は自動生成される）。
 */
export type CalendarEventInput = Omit<CalendarEvent, 'id'> & { id?: EventId };

// ---------------------------------------------------------------------------
// カレンダー API（フレームワーク非依存のエンジン）
// ---------------------------------------------------------------------------

/**
 * カレンダーエンジンの公開 API。
 *
 * `createCalendar` が返すオブジェクトで、状態の購読・ナビゲーション・
 * イベントの CRUD・ビューモデルの取得を提供する。React からは
 * `useCalendar` フック経由で利用する。
 */
export interface CalendarApi {
  /** 現在の状態のスナップショットを返す。 */
  getState(): CalendarState;
  /**
   * 状態変更の通知を購読する。
   * @param listener - 状態が変わるたびに呼ばれるリスナー
   * @returns 購読を解除する関数
   */
  subscribe(listener: () => void): () => void;

  // --- ナビゲーション ---

  /** ビューを切り替える。 */
  setView(view: CalendarViewType): void;
  /** 現在のビュー単位で次の期間へ移動する（月→翌月、週→翌週、…）。 */
  next(): void;
  /** 現在のビュー単位で前の期間へ移動する。 */
  prev(): void;
  /** 今日へ移動する。 */
  today(): void;
  /** 指定日へ移動する。 */
  goTo(date: Date): void;
  /** 表示タイムゾーンを変更する。 */
  setTimeZone(timeZone: TimeZoneId): void;
  /**
   * オプションを部分的に更新する。
   *
   * `initialView` / `initialDate` は作成時専用のため型レベルで受け付けない
   * （ビュー・基準日の変更には `setView` / `goTo` / `today` を使う）。
   * 値が実際に変わらないパッチでは通知は発生しない。
   *
   * `onEventsChange` / `onRangeChange` に `null` を渡すと、登録済みの
   * コールバックを解除できる（{@link CalendarOptionsPatch} を参照）。
   */
  updateOptions(patch: CalendarOptionsPatch): void;
  /**
   * ビューモデルを再構築して購読者に通知する。
   *
   * 状態は変更しないが、`now()` が再評価されるため「今日」の判定と
   * 現在時刻線が最新になる。時間経過に追従させる場合に `setInterval` などから
   * 定期的に呼び出す（React では `useCalendar` の `refreshSeconds` を使う）。
   */
  refresh(): void;
  /**
   * 現在のビュー・基準日・表示範囲を {@link CalendarOptions.onRangeChange} へ
   * 直前の通知内容との差分に関わらず即時通知する。
   *
   * 比較基準（以後 `setView` / `goTo` 等が実際に表示範囲を変えたかどうかを
   * 判定する基準値）もこの呼び出し時点の値へ更新される。`onRangeChange` が
   * 未登録の場合は比較基準の更新のみを行い、コールバックの呼び出しは行わない。
   */
  notifyRangeChange(): void;

  // --- イベント CRUD ---

  /**
   * すべてのソースイベントを返す。
   *
   * 戻り値の配列・各イベントオブジェクトは変更しないこと
   * （変更してもカレンダー内部の状態には反映されない）。
   */
  getEvents(): readonly CalendarEvent[];
  /**
   * イベント一覧を置き換える（外部ストアとの同期用）。
   *
   * 渡した配列・各イベントオブジェクトは、渡した後は変更しないこと。
   */
  setEvents(events: readonly CalendarEvent[]): void;

  // --- リソース ---

  /**
   * すべてのリソースを返す（表示順）。
   *
   * 戻り値の配列・各リソースオブジェクトは変更しないこと。
   */
  getResources(): readonly CalendarResource[];
  /**
   * リソース一覧を置き換える（外部ストアとの同期用）。
   *
   * 渡した配列・各リソースオブジェクトは、渡した後は変更しないこと。
   */
  setResources(resources: readonly CalendarResource[]): void;
  /**
   * イベントを作成する。
   * @returns 作成されたイベント（`id` 確定済み）
   */
  createEvent(input: CalendarEventInput): CalendarEvent;
  /**
   * イベントを更新する。
   *
   * 時間指定のイベントに `{ allDay: true }` だけを指定した場合（`start` / `end` を含まない
   * `patch`）は、`start` / `end` も、時間指定の範囲がかかっていた日をすべて含む終日の範囲へ
   * 書き換える（イベントのタイムゾーンにおける日付。終了がちょうど 0:00 なら、その日は含まない）。
   *
   * @param id - 対象イベントの ID
   * @param patch - 変更内容
   * @param target - 繰り返しイベントの場合の対象オカレンスと適用範囲。
   *   単発イベントでは省略する。
   * @returns 影響を受けた各イベントの before/after 一覧（undo の実装に使う。
   *   単発イベントの変更では対象イベント 1 件のみ、繰り返しのスコープ操作
   *   （オーバーライド生成・シリーズ分割）では影響を受けたイベントすべてを含む）。
   *   無変化のパッチでは空配列を返し、イベント一覧を置き換えない
   *   （{@link CalendarOptions.onEventsChange} も購読者への通知も行わない）
   */
  updateEvent(
    id: EventId,
    patch: CalendarEventPatch,
    target?: { occurrenceStart: Date; scope: RecurringEditScope },
  ): readonly EventChangeEntry[];
  /**
   * イベントを削除する。
   * @param id - 対象イベントの ID
   * @param target - 繰り返しイベントの場合の対象オカレンスと適用範囲。
   *   単発イベントでは省略する。
   * @returns 影響を受けた各イベントの before/after 一覧（undo の実装に使う。
   *   {@link updateEvent} と同様）
   */
  deleteEvent(
    id: EventId,
    target?: { occurrenceStart: Date; scope: RecurringEditScope },
  ): readonly EventChangeEntry[];

  // --- ビューモデル ---

  /** 現在のビューに対応するビューモデルを構築して返す。 */
  getViewModel(): CalendarViewModel;
  /** 現在のビューが表示している日時範囲を返す。 */
  getVisibleRange(): DateRange;
  /**
   * 指定範囲のオカレンス一覧を返す（開始時刻順）。
   *
   * イベント一覧・表示タイムゾーン・`defaultEventMinutes`・`range` が変わらない間は
   * 同じ配列を返す。戻り値の配列・各オカレンスは変更しないこと。
   */
  getOccurrences(range: DateRange): readonly EventOccurrence[];

  // --- ドラッグプレビュー ---

  /**
   * ドラッグ操作のプレビューを設定する（`null` で解除）。
   *
   * 内容が現在のプレビューと等しい場合は状態を変えず、購読者にも通知しない。
   */
  setDragPreview(preview: DragPreview | null): void;

  // --- リソースの階層グルーピング ---

  /**
   * リソースの折りたたみ状態をトグルする（リソース/タイムラインビューに影響する）。
   *
   * 対象リソースが現在の {@link CalendarApi.getResources} に存在しない ID でも
   * 例外を投げず、内部の折りたたみ集合の要素として追加/削除する（後で同じ ID の
   * リソースが追加された場合に備える）。子を持たないリソースを指定しても状態は
   * 変わるが表示への影響はない（トグルボタン自体は {@link TimelineRow.hasChildren} /
   * {@link ResourceColumn.hasChildren} が `true` の行/列にのみ描画されるため）。
   */
  toggleResourceCollapsed(resourceId: string): void;
}
