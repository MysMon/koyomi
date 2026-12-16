# iCalendar（ICS）入出力

Koyomi は、イベントの配列（`CalendarEvent[]`）と iCalendar（RFC 5545、いわゆる `.ics` ファイル）の
文字列を相互変換する関数を提供します。Google カレンダーや Outlook など、iCalendar 形式で
エクスポート・インポートできるカレンダーとのデータ交換に使えます。

- **`eventsToIcs(events, options?)`** — `CalendarEvent[]` → `VCALENDAR`/`VEVENT` 文字列
- **`eventsFromIcs(ics, options?)`** — `.ics` テキスト → `CalendarEvent[]`
- **`eventsFromIcsWithIssues(ics, options?)`** — `.ics` テキスト →
  `{ events: CalendarEvent[]; issues: IcsImportIssue[] }`（不正な VEVENT を個別に
  読み飛ばして残りを取り込む版。詳細は
  [部分取り込みとエラー収集](#部分取り込みとエラー収集eventsfromicswithissues) を参照）

どちらも React に依存しないコア関数で、`@koyomi-cal/react` と
[`@koyomi-cal/react/core`](./api.md#koyomi-calreactcorereact-非依存の単体エントリ) の
両方のエントリから import できます。行の折り返し（75 オクテット。UTF-8 の文字を分断しない）と
TEXT 値のエスケープは RFC 5545 に準拠します。

```ts
import { eventsFromIcs, eventsToIcs } from '@koyomi-cal/react/core';

// エクスポート
const ics = eventsToIcs(calendar.getEvents(), { timeZone: 'Asia/Tokyo' });

// インポート
const events = eventsFromIcs(icsText);
calendar.setEvents(events);
```

## エクスポート（eventsToIcs）

```ts
const ics = eventsToIcs(
  [
    {
      id: 'weekly',
      title: '週次ミーティング',
      start: '2026-07-06T10:00:00',
      end: '2026-07-06T11:00:00',
      timeZone: 'Asia/Tokyo',
      rrule: 'FREQ=WEEKLY;BYDAY=MO',
      exdates: ['2026-07-20T10:00:00'],
    },
  ],
  { timeZone: 'Asia/Tokyo' },
);
// BEGIN:VCALENDAR
// VERSION:2.0
// PRODID:-//koyomi-cal//react-calendar//JA
// CALSCALE:GREGORIAN
// BEGIN:VEVENT
// UID:weekly
// DTSTAMP:20260701T000000Z
// DTSTART;TZID=Asia/Tokyo:20260706T100000
// DTEND;TZID=Asia/Tokyo:20260706T110000
// RRULE:FREQ=WEEKLY;BYDAY=MO
// EXDATE;TZID=Asia/Tokyo:20260720T100000
// SUMMARY:週次ミーティング
// END:VEVENT
// END:VCALENDAR
```

### オプション

| オプション | 既定値 | 説明 |
| --- | --- | --- |
| `timeZone` | 実行環境のローカル TZ | `timeZone` を持たないイベントの日時の解釈に用いるタイムゾーン（カレンダーの表示タイムゾーンに相当） |
| `defaultEventMinutes` | `60` | `end` 省略時の時間指定イベントの長さ（分）。DTEND は常に明示的に出力される |
| `dtstamp` | 現在時刻 | 各 VEVENT の `DTSTAMP` に書く時刻。テストや差分比較で出力を固定したい場合に指定する |
| `prodId` | `-//koyomi-cal//react-calendar//JA` | `PRODID` の値 |

### 日時の表現

| イベントの状態 | 出力 |
| --- | --- |
| 終日（`allDay: true`） | `DTSTART;VALUE=DATE:20260801` 形式。`end` は排他のままなので、Koyomi の `end` の値がそのまま `DTEND` になる（`end` 省略時は翌日） |
| `timeZone` あり | `DTSTART;TZID=Asia/Tokyo:20260706T100000` 形式（イベント TZ の現地時刻）。`VTIMEZONE` 定義は出力せず、`TZID` には IANA タイムゾーン ID をそのまま使う |
| `timeZone` なし・オフセットなし文字列 | フローティング時刻（`DTSTART:20260701T100000`）。取り込んだ側のタイムゾーンで解釈される、Koyomi の「オフセットなし文字列」と同じ意味 |
| `timeZone` なし・`Date` / オフセット付き文字列 | UTC（`DTSTART:20260701T010000Z`） |

ミリ秒は秒へ切り捨てられます（iCalendar の日時は秒精度のため）。

### 繰り返しの表現

| Koyomi 側 | iCalendar 側 |
| --- | --- |
| `rrule` | `RRULE`。`UNTIL` は RFC 5545 の要求どおり `DTSTART` と型を揃えて出力される。`timeZone` のあるイベントは Koyomi の「イベント TZ の現地時刻」（[繰り返し予定: タイムゾーンとの関係](./recurrence.md#タイムゾーンとの関係) を参照）から UTC 表記へ、`timeZone` のない UTC 形式のイベントはオプションの `timeZone` の現地時刻として解釈して UTC 表記へ変換される。フローティングのイベントは現地時刻形式（`Z` なし）で出力される。終日イベントの `UNTIL` は日付形式になる |
| `exdates` | `EXDATE`（`TZID` / `VALUE=DATE` 付き。同じ形式の値はカンマ結合） |
| `rdates` | `RDATE`（同上） |
| オーバーライド（`recurringEventId` + `originalStart`） | マスターと同じ `UID` を持つ VEVENT + `RECURRENCE-ID`。オーバーライド自身の `id` は iCalendar に対応する表現がないため出力に含まれない。`timeZone` を省略したオーバーライドはマスターの `timeZone` を引き継いで出力される |

### 出力されないフィールド

`color` / `resourceId` / `editable` / `overlap` / `constraint` / `extendedProps` は
表示・操作のための Koyomi 固有フィールドのため、iCalendar には出力されません。

## インポート（eventsFromIcs）

```ts
const events = eventsFromIcs(icsText);
// TZID 付きの日時 → timeZone とオフセットなし文字列の組
// events[0] = {
//   id: 'weekly',
//   title: '週次ミーティング',
//   start: '2026-07-06T10:00:00',
//   end: '2026-07-06T11:00:00',
//   timeZone: 'Asia/Tokyo',
//   rrule: 'FREQ=WEEKLY;BYDAY=MO',
//   exdates: ['2026-07-20T10:00:00'],
// }
```

改行は CRLF / LF のどちらでも受け付けます。テキスト先頭の BOM（U+FEFF）と、`BEGIN` / `END` 行の
末尾の空白は無視されます。プロパティ名・パラメータ名・パラメータ値（`VALUE=DATE` や
`RANGE=THISANDFUTURE` など）の大文字小文字は区別しません。

`UID`・日時（`DTSTART` / `DTEND` / `EXDATE` / `RDATE` / `RECURRENCE-ID`）・`DURATION` / `RRULE` /
`STATUS` の値は、前後の空白を無視して解釈します（カンマ区切りの `EXDATE` / `RDATE` は各値の前後）。
`SUMMARY` / `LOCATION` / `DESCRIPTION` の値の空白はそのまま保持されます。

### オプション

| オプション | 既定値 | 説明 |
| --- | --- | --- |
| `timeZone` | 実行環境のローカル TZ | `TZID` を持たない日時の解釈に用いるタイムゾーン（カレンダーの表示タイムゾーンに相当）。UTC 形式の `DTSTART` を持つ VEVENT の `UNTIL` と日付形式の `EXDATE` / `RECURRENCE-ID` の変換、フローティング・終日のシリーズ分割点の解釈に使う |

| `resolveTimeZone` | なし | IANA タイムゾーン ID として無効な `TZID` を IANA タイムゾーン ID に読み替える関数（`(tzid: string) => string \| undefined`）。詳細は [IANA として無効な TZID の読み替え](#iana-として無効な-tzid-の読み替え) を参照 |

表示タイムゾーンを設定しているカレンダー（`CalendarOptions.timeZone`）へ取り込む場合は、
同じ値を `timeZone` に渡します。`eventsToIcs` の `timeZone` と同じ値で往復すると、
オカレンス展開の結果が対称に維持されます。

### IANA として無効な TZID の読み替え

`TZID` は IANA タイムゾーン ID（`Asia/Tokyo` など）として解釈されます。Outlook が出力する
Windows のタイムゾーン名（`Tokyo Standard Time` など）のように IANA として無効な `TZID` は、
`resolveTimeZone` に読み替えの関数を渡すと取り込めます。

```ts
import { eventsFromIcs } from '@koyomi-cal/react';

// アプリが扱うタイムゾーン名だけを対応づける
const windowsZones: Record<string, string> = {
  'Tokyo Standard Time': 'Asia/Tokyo',
  'Eastern Standard Time': 'America/New_York',
};

const events = eventsFromIcs(icsText, {
  resolveTimeZone: (tzid) => windowsZones[tzid],
});
// DTSTART;TZID="Tokyo Standard Time":20260706T100000
// => { start: '2026-07-06T10:00:00', timeZone: 'Asia/Tokyo', ... }
```

- 関数は `DTSTART` / `DTEND` / `EXDATE` / `RDATE` / `RECURRENCE-ID` の `TZID` に適用されます。
  引数は引用符を除いた `TZID` の値です
- IANA として有効な `TZID` では呼ばれません
- `undefined` を返した `TZID`、IANA として無効な ID を返した `TZID` は読み替えられず、
  `resolveTimeZone` を渡さない場合と同じく取り込み不能（`Error`。`eventsFromIcsWithIssues` では
  その VEVENT が `issues` に記録される）になります

Windows のタイムゾーン名と IANA タイムゾーン ID の対応表は Koyomi に含まれません。網羅的な対応が
必要な場合は、Unicode CLDR の `windowsZones` などのデータをアプリ側で用意して渡します。

### 変換規則

変換規則はエクスポートの逆です。

| iCalendar 側 | Koyomi 側 |
| --- | --- |
| `UID` | `id`。`UID` がない（値が空のものを含む）VEVENT には出現順の `ics-event-1` のような ID を自動生成する |
| `SUMMARY` / `LOCATION` / `DESCRIPTION` | `title`（ない場合は空文字）/ `location` / `description` |
| `VALUE=DATE` の `DTSTART`/`DTEND` | `allDay: true` と `'YYYY-MM-DD'` 文字列 |
| `DTEND` | `end`。長さを持たない `DTEND` の扱いは [終了の決め方](#終了の決め方dtend--duration) を参照 |
| `DURATION` | `DTEND` がない場合に、`DTSTART` に加算した値が `end` になる。詳細は [終了の決め方](#終了の決め方dtend--duration) を参照 |
| `TZID` 付きの日時 | `timeZone`（`DTSTART` の TZID）とオフセットなし文字列。`DTSTART` と異なる TZID の値（`DTEND` 等）は絶対時刻の `Date` になる |
| UTC（末尾 `Z`）の日時 | `'2026-07-01T01:00:00Z'` 形式のオフセット付き文字列 |
| フローティング時刻 | オフセットなし文字列（表示タイムゾーンで解釈される） |
| `RRULE` | `rrule`。UTC 表記の `UNTIL` はイベント TZ（`timeZone` のない UTC 形式のイベントは表示タイムゾーン）の現地時刻へ変換される。フローティングのイベントの `UNTIL` は現地時刻のまま取り込まれる。時間指定の VEVENT の日付形式の `UNTIL` の扱いは [時間指定シリーズに対する日付形式の値](#時間指定シリーズに対する日付形式の値) を参照 |
| `EXDATE` / `RDATE` | `exdates` / `rdates`（複数プロパティ・カンマ区切りの両方を合成）。時間指定の VEVENT の `EXDATE;VALUE=DATE` / `RDATE;VALUE=DATE` の扱いは [時間指定シリーズに対する日付形式の値](#時間指定シリーズに対する日付形式の値) を参照 |
| `RECURRENCE-ID` 付きの VEVENT | オーバーライド。`recurringEventId` に `UID`、`originalStart` に `RECURRENCE-ID` の値が入り、`id` は「`UID@RECURRENCE-ID の値`」（例: `weekly@20260713T100000`）で生成される。時間指定のマスターに対する `RECURRENCE-ID;VALUE=DATE` の扱いは [時間指定シリーズに対する日付形式の値](#時間指定シリーズに対する日付形式の値) を参照 |
| `RECURRENCE-ID;RANGE=THISANDFUTURE` 付きの VEVENT | 「これ以降」のシリーズ分割。同じ `UID` のマスターの繰り返しを分割点の直前で打ち切り、分割点以降を新しい独立イベントとして取り込む。詳細は [シリーズ分割](#シリーズ分割recurrence-idrangethisandfuture) を参照 |
| `STATUS:CANCELLED` + `RECURRENCE-ID` | 「そのオカレンスの削除」として、同じ `UID` のマスターの `exdates` に変換される（マスターが同じ ICS 内にない場合は無視）。`RANGE=THISANDFUTURE` が付いている場合は「これ以降の削除」としてシリーズを打ち切る。`RECURRENCE-ID` のない `STATUS:CANCELLED` の VEVENT は取り込まれない |

### 終了の決め方（DTEND / DURATION）

`end` は `DTEND`、なければ `DURATION` から決まります。どちらからも決まらない場合は `end` の
ないイベントになり、表示時は時間指定なら `defaultEventMinutes`、終日なら 1 日の長さになります。

| VEVENT の内容 | `end` |
| --- | --- |
| `DTSTART` より後の `DTEND` | `DTEND` の値（`DURATION` があっても `DTEND` を使う） |
| `DTSTART` と同じ、または `DTSTART` より前の時点の `DTEND`（時間指定） | 設定しない（既定の長さになる） |
| `DTSTART` と同じ、または `DTSTART` より前の日付の `DTEND`（終日） | 設定しない（1 日の終日イベントになる） |
| `DTEND` がなく `DURATION` がある | `DTSTART` に `DURATION` を加算した値 |

`DURATION` は RFC 5545 の形式（`P1W`、`P2D`、`P1DT2H`、`PT1H30M`、`PT90S` など。先頭の `+` は
省略可）を解釈します。日・週は暦日として、時・分・秒は実時間として、この順に加算します。

| `DTSTART` の形式 | `DURATION` の加算 |
| --- | --- |
| `TZID` 付き | 日・週はイベント TZ の暦日として加算する（DST の切り替えを跨いでも同じ現地時刻になる）。`end` はイベント TZ の現地時刻のオフセットなし文字列になる |
| UTC（末尾 `Z`） | 1 日を 24 時間として加算し、`end` は UTC のオフセット付き文字列になる |
| フローティング | 現地時刻の数字のまま加算し、`end` はオフセットなし文字列になる |
| `VALUE=DATE`（終日） | 日・週だけの `DURATION`（`P3D`、`P1W` など）が排他的な終了日になる（`DTSTART;VALUE=DATE:20260801` と `DURATION:P3D` なら `end: '2026-08-04'`） |

```ts
const [event] = eventsFromIcs(
  [
    'BEGIN:VEVENT',
    'UID:overnight',
    'DTSTART;TZID=America/New_York:20260307T090000',
    'DURATION:P1D',
    'SUMMARY:泊まり込み',
    'END:VEVENT',
  ].join('\r\n'),
);
// event.start === '2026-03-07T09:00:00'
// event.end === '2026-03-08T09:00:00'
// （3/8 は DST の開始日のため、実時間の長さは 23 時間）
```

- `TZID` 付きの `DTSTART` で、終了が DST の巻き戻りによって 2 回現れる現地時刻の 2 回目に
  当たる場合、`end` は絶対時刻の `Date` になります（オフセットなし文字列は 1 回目を指すため）
- 長さが 0 以下の `DURATION`（`PT0S`、`-PT30M` など）、解釈できない `DURATION`、終日の
  VEVENT で時・分・秒を含む `DURATION`（`PT12H` など）は、`DURATION` がないものとして扱います

`eventsToIcs` は `DURATION` を出力せず、終了を常に `DTEND` で書き出します。

### 時間指定シリーズに対する日付形式の値

時間指定（`DTSTART` が日時）の VEVENT に、日付だけの値（`UNTIL=20260705` や `VALUE=DATE`）が
指定されている場合は、次のように解釈します。「イベントのタイムゾーン」は `TZID` 付きの
`DTSTART` ならそのタイムゾーン、UTC 形式・フローティングの `DTSTART` なら表示タイムゾーン
（`timeZone` オプション）です。

| 日付形式の値 | 解釈 |
| --- | --- |
| `RRULE` の `UNTIL=20260705` | イベントのタイムゾーンで、その日の終わりまで（その日のオカレンスを含む）。開始時刻や UTC オフセットによって打ち切り位置は変わらない |
| `EXDATE;VALUE=DATE:20260702` | イベントのタイムゾーンで、その日付に開始するオカレンスを除外する |
| `RDATE;VALUE=DATE:20260710` | イベントのタイムゾーンで、その日付の `DTSTART` と同じ現地時刻に開始するオカレンスを追加する |
| `RECURRENCE-ID;VALUE=DATE:20260702` | 同じ `UID` のマスターの、その日付に開始するオカレンスを指す。通常のオーバーライド・`STATUS:CANCELLED`・`RANGE=THISANDFUTURE` のいずれにも適用される |

```ts
const [event] = eventsFromIcs(
  [
    'BEGIN:VEVENT',
    'UID:nightly',
    'DTSTART;TZID=America/New_York:20260701T210000',
    'RRULE:FREQ=DAILY;UNTIL=20260705',
    'EXDATE;VALUE=DATE:20260702',
    'SUMMARY:夜間バッチ',
    'END:VEVENT',
  ].join('\r\n'),
);
// event.rrule === 'FREQ=DAILY;UNTIL=20260705T235959Z'（ニューヨークの 7/5 の終わりまで）
// event.exdates => ['2026-07-02T21:00:00']（ニューヨークの 7/2 21:00 のオカレンス）
```

`RECURRENCE-ID;VALUE=DATE` を持つ VEVENT の `id` は、日時に読み替える前の値を使った
「`UID@RECURRENCE-ID の値`」（例: `nightly@20260702`）です。同じ `UID` のマスターが同じ ICS 内に
ない場合は読み替えず、日付のまま `originalStart` に入ります。終日（`VALUE=DATE` の `DTSTART`）の
VEVENT では、日付形式の値はそのまま日付として扱います。

### シリーズ分割（RECURRENCE-ID;RANGE=THISANDFUTURE）

`RECURRENCE-ID` に `RANGE=THISANDFUTURE` パラメータが付いた VEVENT は、単一オカレンスの
オーバーライドではなく「この予定とそれ以降」の変更として取り込まれます。カレンダー上の
対話操作（[繰り返し予定](./recurrence.md) の「これ以降のすべての予定」）と同じ意味論で、
同じ `UID` のマスターをシリーズ分割に変換します。

- **旧シリーズ** — マスターの `rrule` を分割点（`RECURRENCE-ID` の値）の直前の
  オカレンスで `UNTIL` 打ち切りにする（`COUNT` は `UNTIL` に置き換わる）
- **新シリーズ** — 分割点以降を引き継ぐ独立イベントになる。`id` は
  「`UID@RECURRENCE-ID の値`」（単一オーバーライドの `id` と同じ規則）で、
  `recurringEventId` / `originalStart` は持たない
  - `start` はオーバーライド VEVENT の `DTSTART`（分割点から日時をずらす変更を表現できる）
  - `rrule` はマスターの値を引き継ぎ、`COUNT` は消化済み回数（分割点より前の
    オカレンス数）を差し引いた残数になる。オーバーライド VEVENT 自体に `RRULE` が
    ある場合はその値を使う
  - `SUMMARY` / 終了（`DTEND` または `DURATION`）/ `LOCATION` / `DESCRIPTION` / `EXDATE` /
    `RDATE` は、オーバーライド VEVENT にあればその値を、なければマスターの値を引き継ぐ。
    終了は [終了の決め方](#終了の決め方dtend--duration) で `end` が決まる場合だけ
    「ある」ものとして扱う（`DTSTART` 以前の時点の `DTEND` は、ないものとして扱う）
- **付け替え** — 分割点以降（分割点ちょうどを含む）の通常オーバーライド・`EXDATE`・
  `RDATE` は新シリーズへ付け替えられる。分割点より前のものは旧シリーズに残る
- **日時をずらす分割** — オーバーライド VEVENT の `DTSTART` が分割点と異なる場合、
  新シリーズは分割点以降の全オカレンスが同じだけ動いたものになる。マスターから
  引き継ぐ `EXDATE`・`RDATE`・オーバーライドの `originalStart`・`RRULE` の `UNTIL` と、
  `RRULE` の曜日・日・時刻を固定する部分は、その移動に合わせて書き換えられる
  （規則は [繰り返し予定: シリーズを動かすパッチ](./recurrence.md#シリーズを動かすパッチ) と同じ）。
  オーバーライド VEVENT 自体が持つ `RRULE` / `EXDATE` / `RDATE` は書かれた値のまま使う
- **複数の分割** — 同じ `UID` に複数の `RANGE=THISANDFUTURE` がある場合は分割点の
  昇順に連鎖適用され、前の分割で生まれた新シリーズが次の分割の対象になる
  （ICS 内の出現順には依存しない）
- **`STATUS:CANCELLED` との組み合わせ** — 「これ以降の削除」として、マスターを
  分割点の直前で打ち切り、分割点以降のオーバーライド・`EXDATE`・`RDATE` を取り除く
- **`RRULE` のないマスター** — `RDATE` のみで繰り返すマスターは、分割点より前の
  `RDATE` を旧シリーズに、以降の `RDATE` を新シリーズに振り分けて分割する

同じ `UID` のマスター（`RRULE` または `RDATE` を持つ VEVENT）が同じ ICS 内に
見つからない場合、または `eventsFromIcsWithIssues` でマスターが `issues` 側に
回っている場合は、分割せず単一オカレンスのオーバーライドとして取り込まれます
（`STATUS:CANCELLED` 付きなら単一オカレンスの削除として `exdates` に変換されます）。

分割点の日時は `RECURRENCE-ID` の形式に従って解釈されます。`TZID` 付きはそのタイムゾーンの
現地時刻、UTC（末尾 `Z`）は絶対時刻、フローティングと日付形式（終日）は `UNTIL` の取り込みと
同じく表示タイムゾーン（`timeZone` オプション、省略時は実行環境のローカルタイムゾーン）で
解釈されます。時間指定のマスターに対する日付形式の `RECURRENCE-ID` は、マスターのその日付に
開始するオカレンスが分割点になります
（[時間指定シリーズに対する日付形式の値](#時間指定シリーズに対する日付形式の値) を参照）。

分割結果の 2 系列は独立したイベントのため、`eventsToIcs` ではそれぞれ別の `UID` の
VEVENT として書き出されます（`RANGE=THISANDFUTURE` は出力されません）。書き出した ICS を
再インポートしても、オカレンス展開の結果は変わりません。

## 部分取り込みとエラー収集（eventsFromIcsWithIssues）

`eventsFromIcs` は VEVENT 単位の不正（後述の「エラーにする」表に該当するもの）が
1 件でもあると ICS 全体を `Error` として投げます。外部カレンダーからエクスポート
された ICS の一部だけが壊れている場合に、正常な VEVENT だけでも取り込みたいときは
`eventsFromIcsWithIssues(ics)` を使います。

```ts
import { eventsFromIcsWithIssues } from '@koyomi-cal/react/core';

const { events, issues } = eventsFromIcsWithIssues(icsText);
calendar.setEvents(events);
for (const issue of issues) {
  console.warn(`VEVENT #${issue.index}（UID: ${issue.uid ?? '不明'}）を読み飛ばしました: ${issue.message}`);
}
```

- `events` — 取り込めた `CalendarEvent[]`（不正な VEVENT はスキップ）
- `issues` — 読み飛ばした VEVENT ごとの `IcsImportIssue` の配列（ICS 内の出現順）
  - `index` — ICS 内の VEVENT の出現順（0 始まり）
  - `uid` — 対象 VEVENT の `UID`（省略されていた場合は `null`）
  - `summary` — 対象 VEVENT の `SUMMARY`（省略されていた場合は `null`）
  - `message` — 読み飛ばした理由（`eventsFromIcs` が投げるものと同じ `Error` のメッセージ）

`STATUS:CANCELLED` のオーバーライドは `eventsFromIcs` と同じくマスターの `exdates` に
変換されますが、マスターの VEVENT 自体が不正で `issues` 側に回っている場合は反映先が
ないため無視されます。

`BEGIN`/`END` の対応が取れないコンポーネント構造・`':'` のない行など、特定の VEVENT
に閉じない ICS 全体の構造の不正は、`eventsFromIcs` と同様に `eventsFromIcsWithIssues`
でも `Error` を投げます（`issues` には積まれません）。次の「非対応構文の扱い」の
「エラーにする」表のうち、`DTSTART` のない VEVENT・無効な `TZID`・解釈できない日時値・
不正な `RRULE` の 4 つが VEVENT 単位の issue に
変換される対象で、残り 2 つ（構造の不正）は両 API とも常に `Error` になります。

## 非対応構文の扱い

RFC 5545 のうち Koyomi のイベントモデルに対応する表現がない構文は、
「無視する」ものと「エラーにする」ものに分かれます。

**無視する**（該当部分を読み飛ばし、残りは正常に取り込む）:

| 構文 | 扱い |
| --- | --- |
| `VTIMEZONE` 定義 | 無視。`TZID` は独自定義ではなく IANA タイムゾーン ID として解釈する（Google カレンダー・Outlook の IANA ID 出力と互換）。IANA として無効な `TZID` は [`resolveTimeZone`](#iana-として無効な-tzid-の読み替え) で読み替えられる |
| `EXRULE` | 無視（RFC 5545 で廃止されたプロパティ） |
| `VALUE=PERIOD` の `RDATE` | 無視（期間付き RDATE は表現できないため） |
| `VALARM`、`VTODO` / `VJOURNAL` / `VFREEBUSY` などの VEVENT 以外のコンポーネント | 無視 |
| `DTSTAMP` / `SEQUENCE` / `ORGANIZER` / `ATTENDEE` / `X-` プロパティなどの未対応プロパティ | 無視 |
| `RECURRENCE-ID` のない同一 `UID` の VEVENT の 2 件目以降 | 無視（最初の 1 件を取り込み、`id` が重複した配列を返さない。`eventsFromIcsWithIssues` では読み飛ばした VEVENT が `issues` に記録される） |

**エラーにする**（`Error` を投げる）:

| 条件 | 理由 |
| --- | --- |
| `DTSTART` のない VEVENT | 開始日時がないと `CalendarEvent` を構成できない |
| IANA として無効で、[`resolveTimeZone`](#iana-として無効な-tzid-の読み替え) でも読み替えられない `TZID`（Outlook が出力する Windows のタイムゾーン名等） | 黙って別のタイムゾーンで解釈すると日時が静かにずれるため |
| 解釈できない日時値・不正な `RRULE` | 同上 |
| `':'` のない行、`BEGIN`/`END` の対応が取れないコンポーネント構造 | iCalendar として不正なため |

## 往復変換（round-trip）の注意

エクスポート → インポートで**オカレンス展開の結果（絶対時刻・タイトル・終日区分）は維持されます**が、
フィールドの表現は次の点で正規化されます。

- オーバーライドの `id` は「`UID@RECURRENCE-ID の値`」に置き換わる（iCalendar ではオーバーライドがマスターと `UID` を共有するため）
- `end` を省略したイベントは、明示的な `end`（時間指定は `defaultEventMinutes` 分後、終日は翌日）を持つようになる
- 日時は文字列表現に正規化される（`Date` → `'...Z'` 文字列、秒の補完、ミリ秒の切り捨て）
- `rrule` は正規化される（大文字化、`RRULE:` プレフィックスの除去）

## 関連ページ

- [予定の管理](./events.md)
- [繰り返し予定](./recurrence.md)
- [タイムゾーン](./timezones.md)
- [API リファレンス](./api.md)
