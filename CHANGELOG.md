# 変更履歴

このファイルの形式は [Keep a Changelog](https://keepachangelog.com/ja/1.1.0/) に、
バージョン番号は [セマンティックバージョニング](https://semver.org/lang/ja/) に従います。
0.x の間は API が破壊的に変わる可能性があります。バージョニングの運用方針の詳細は
[docs/versioning.md](./docs/versioning.md) を参照してください。

## [Unreleased]

### 修正

- **[重要]** `fromWallClock` の曖昧な時刻（DST の巻き戻りで 2 回現れる時刻）の解決が実行環境のローカルタイムゾーンに依存し、ローカルより東のゾーン（`Australia/Sydney`・`Pacific/Auckland` 等）で docs の「早い方のオフセット」規則に反して遅い方を返す問題を修正。`'later'` 指定が実質無効になる問題、`addMinutesInZone` で巻き戻り日の 60 分加算が 120 分進む問題も同時に解消。切替前後のオフセットからの逆算と現地時刻への往復検証で自前解決し、TZDate の setter への解決委譲をやめた
- **[重要]** ICS 取り込みで UTC 形式の `DTSTART` を持つ VEVENT の `UNTIL` を実行環境のローカルタイムゾーンの現地時刻へ変換していた問題を修正。表示タイムゾーンがローカルと異なるカレンダーで、Google/Outlook 由来の ICS を取り込むと `UNTIL` 後のオカレンスが余分に現れていた。`eventsFromIcs` / `eventsFromIcsWithIssues` に表示タイムゾーンを渡す `timeZone` オプション（`EventsFromIcsOptions`）を追加し、フローティング・終日のシリーズ分割点の解釈にも同じ値を使う（省略時は従来どおりローカルタイムゾーン）
- **[重要]** 時間指定の繰り返しの 1 オカレンスを「この予定のみ」で終日へ変換すると、そのオーバーライドが以後のスコープ操作から見つからなくなる問題を修正（削除が効かない・再変更で二重になる・ID 指定の削除で元のオカレンスが復活する）。`originalStart` の終日解釈をオーバーライド自身ではなくマスターの区分に従わせ、展開時の解釈と一致させた
- **[重要]** 「これ以降」で開始日時を変えると、新シリーズへ付け替えられた EXDATE・RDATE・オーバーライドが新しい時刻と噛み合わず、削除済みオカレンスの復活・オカレンスの二重表示が起きる問題を修正。付け替えるデータも同じ現地時刻差（終日は同じ日数）だけ平行移動する。分割点ちょうどの RDATE は新シリーズの `start` が表すため引き継がないようにし、RDATE 由来のオカレンスを「これ以降」で動かした際のゴーストも解消
- `startOfWeekInZone` が週開始日の「日の開始」へ再正規化せず、深夜 0:00 に DST が切り替わるゾーン（`America/Santiago` 等）の切替日を基準にすると週ビュー・タイムライン週スケールの週開始が 1:00 になる問題を修正（週初日 0:00 開始の予定の消失・誤った `continuesBefore` を解消）
- DST 巻き戻り日（実時間 25 時間）に、2 回現れる時間帯の 2 回目に終わる予定の表示分が逆転（`endMinutes < startMinutes`）し、週/日・リソース・タイムラインビューから予定が消える問題を修正。開始の現地時刻の位置から実時間の長さを保って表示する
- 深夜 0:00 に DST が切り替わる日を基準にすると、リストビューが `listDays` + 1 日分のセクションを生成する問題を修正
- `useCalendarClipboard` の貼り付け先の制約判定が、イベント個別の `timeZone` を無視して表示タイムゾーンで日時文字列を解釈し、`eventOverlap: false` でも重なる貼り付けが通る問題を修正
- `timeZone` を持つ終日イベントをドラッグ・キーボードで移動すると日付が 1 日ずれることがある問題を修正。ビルトインの操作（移動・リサイズ・終日への変換）は終日イベントの変更をタイムゾーンに依存しない日付キー文字列（`'YYYY-MM-DD'`）で書き込むようになった（`onEventChange` の `changes` に入る変更後の `start` / `end` も日付キー文字列になる）
- `INTERVAL` が 1 未満の RRULE（RFC 5545 違反）が検証を通過し、展開結果が黙って 0 件になる問題を修正。他の不正な RRULE と同じく `Error` を投げる
- 「この予定のみ削除」を同じオカレンスに繰り返すと `exdates` に同じ値が積み上がる問題を修正（重複しては追加しない）
- ICS 取り込みで `RECURRENCE-ID` のない同一 `UID` の VEVENT が複数あると `id` が重複した配列を返す問題を修正。最初の 1 件を取り込み、`eventsFromIcsWithIssues` では読み飛ばした VEVENT を `issues` に記録する
- `isoWeekNumberInZone` / 繰り返し展開の内部変換が西暦 0〜99 年を 1900 年代として誤変換する問題を修正（`fromWallClock` と同じ setter 経由の組み立てに統一）
- **[重要]** `FREQ=HOURLY` / `MINUTELY` / `SECONDLY` に `INTERVAL` と `BYHOUR` / `BYMINUTE` / `BYSECOND` を組み合わせた RRULE で、開始時刻から `INTERVAL` 刻みに進んでも指定の時・分・秒に一致しない場合（例: 10:00 開始の `FREQ=HOURLY;INTERVAL=2;BYHOUR=9`）に、`expandRecurrence` / `previousOccurrenceStart` / `countOccurrencesBefore` と、それらを使うオカレンス展開・スコープ編集が処理を終えずに固まる問題を修正。オカレンスを 1 件も生成しないルールとして扱う
- **[重要]** Shadow DOM 内の入力欄（`input` / `textarea` / `select` / `contentEditable`）にフォーカスがある間も、`useCalendarShortcuts` / `useCalendarHistory` / `useCalendarClipboard` のキーボードショートカットが反応して入力を奪う問題を修正（Web Components 内のフォームで文字入力・コピー・貼り付け・取り消しができなくなっていた）。キー入力が実際に起きた要素を `composedPath()` で判定する
- **[重要]** バンドラ（Vite・webpack 等）で本番ビルドしたブラウザ向けバンドルでも開発ビルドと判定され、開発時専用の警告（予定色のコントラスト判定など）が本番でも実行される問題を修正。`process.env.NODE_ENV` をバンドラが静的に置換できる形で参照する。あわせて、コントラスト判定をレンダーごとではなくイベント・リソースの変更時に、色ごとに 1 回だけ行うようにした（ドラッグ中の全イベント走査を解消）
- ミリ秒を持つ開始時刻の繰り返しで、1970 年より前に始まるシリーズのオカレンスが 1 秒早くずれて初回が欠ける問題、`FREQ=HOURLY` / `MINUTELY` / `SECONDLY` の 2 回目以降のオカレンスからミリ秒が失われる問題を修正。開始時刻の秒未満はすべてのオカレンスで維持される
- 秋の DST 切替で 2 回現れる現地時刻の 2 回目に始まる繰り返しが、初回のオカレンスを開始時刻より前（1 回目の同じ現地時刻）に生成する問題を修正。初回は開始時刻そのものになり、開始時刻より前のオカレンスは生成されない
- `COUNT` が 0 以上の整数でない RRULE（`COUNT=-1`・`COUNT=1.5` 等）が検証を通過し、終了しないシリーズとして展開される問題を修正。他の不正な RRULE と同じく `Error` を投げる（`COUNT=0` はオカレンスを 1 件も生成しないルールとして受理する）
- `parseRecurrenceRule` が、`validateRecurrenceRuleState` を通らない状態を `editable` として返す問題を修正。`FREQ=MONTHLY` で 1〜31・-1 以外の `BYMONTHDAY`（理由コード `monthlyByMonthDayOutOfRange`）と 1 未満の `COUNT`（`countOutOfRange`）は `unsupported` になり、重複した `BYDAY` は 1 つにまとめられる
- `addDaysInZone` / `addMonthsInZone` の加算結果が曖昧な時刻・存在しない時刻になる場合の解決が、実行環境のローカルタイムゾーンに依存する問題を修正。`fromWallClock` と同じ規則（曖昧な時刻は早い方、存在しない時刻は繰り上げ）で解決する
- 同じ曜日に複数の `businessHours` ルールがある場合、複数のルールにまたがる範囲（9:00〜18:00 と 18:00〜21:00 に対する 17:00〜19:00 等）が営業時間外と判定される問題を修正。同じ曜日のルールは和集合で判定する
- 内容が変わらない `updateEvent`、同じ内容の `setDragPreview`、基準日が既に現在時刻のときの `today()` が、購読者への通知・`onEventsChange` の呼び出し・ビューモデルの作り直しを起こす問題を修正
- 英語カタログ（`enMessages`）の繰り返しルールの説明文が、`UNTIL` の日付を UTC の日付で表示する問題を修正。日本語カタログと同じくイベントのタイムゾーンの現地日付で表示する
- ICS 取り込みで、時間指定の VEVENT の日付形式の `UNTIL`（`UNTIL=20260710`）がその日のオカレンスを落とす問題を修正。イベント TZ の「その日の終わりまで」として取り込む
- ICS 取り込みで、時間指定シリーズに対する日付形式（`VALUE=DATE`）の `EXDATE` / `RECURRENCE-ID` がどのオカレンスにも一致しない問題を修正。その日付に開始するオカレンスを指すものとして取り込む
- ICS 取り込みで、時間指定シリーズに対する日付形式（`VALUE=DATE`）の `RDATE` が、その日付の 0:00 に開始するオカレンスとして取り込まれていた問題を修正。その日付の `DTSTART` と同じ現地時刻に開始するオカレンスとして取り込む
- ICS 取り込みで、`DTSTART` と同じ、または `DTSTART` より前の時点の `DTEND` を持つ時間指定の VEVENT が、どのビューにも表示されない予定になる問題を修正。`DTSTART` 以前の時点の `DTEND` は `end` を設定せず、既定の長さで取り込む
- ICS 取り込みで、先頭に BOM のあるテキストと小文字の `value=period` を持つ `RDATE` が `Error` になる問題、`BEGIN` / `END` 行の末尾に空白のある VEVENT が黙って読み飛ばされる問題を修正
- ICS 取り込みで、値の末尾に空白のある日時（`DTSTART:20260701T100000 ` など）・カンマの後に空白のある `EXDATE` / `RDATE` が `Error` になる問題、末尾に空白のある `UID` / `STATUS` / `RECURRENCE-ID` が同じ `UID` のマスターや `CANCELLED` と一致しない問題を修正。`UID`・日時・`RRULE`・`STATUS` の値は前後の空白を無視して解釈する。値が空の `UID` は `UID` がないものとして ID を自動生成する
- 予定・リソースのフィールド（`extendedProps`・`editable`・`resourceIds`・リソースの `title` など）だけを変更したとき、`memo` 化されたイベントボタン・列・行が再レンダーされず、`renderEvent` などのレンダラーや操作ハンドラに変更前の内容が渡り続ける問題を修正
- `TimeGridView` / `ResourceView` / `VirtualResourceView` の `initialScrollTime` と行・列の実測が、グリッドが後から表示された場合（ビュー切り替え・`viewModel` の遅延など）に適用されない問題を修正
- 月ビュー・複数月ビュー・終日行で、ドラッグ中（移動・リサイズ）の予定のセグメントに `data-koyomi-dragging` が付かない問題を修正
- `useVirtualizer`（`VirtualListView` / `VirtualResourceView` / `VirtualTimelineView`）で、アイテムの実測が反映されるたびにスクロール位置が実測前の位置へ巻き戻される問題を修正（連続したホイールスクロールが進まない、`scrollToIndex` の直後に位置がずれる）。実測反映時の補正は、その時点の実際のスクロール位置を基準に、先頭可視アイテムのずれ分だけを加える
- `VirtualListView` で、フォーカス中のイベント行が描画範囲外へスクロールされるとブラウザのフォーカスが失われる問題を修正
- `VirtualResourceView` / `VirtualTimelineView` で、フォーカス中の予定が削除や表示期間の移動で消えた後に同じ予定が再び表示されると、その間にビュー外の要素（ツールバーのボタン・入力欄など）へ移したフォーカスを奪う問題を修正。フォーカスを戻すのは、描画範囲外の行・列の保持への切り替えで要素が作り直されてフォーカスが失われた場合だけ（`VirtualListView` も同じ）
- **[重要]** ドラッグでの移動・リサイズの確定後や Escape でのキャンセル後に、次の予定クリックや Enter / Space が 1 回無視される問題を修正（ボタンを離した位置に予定要素がないと、click の抑制が次の操作まで持ち越されていた）。抑制されるのは、その操作自身が発火させた click だけになる
- **[重要]** `useExternalDrag` の週/日・リソースビューへのドロップ位置が `slotMinTime` / `slotMaxTime` を無視し、列の高さを 0:00〜24:00 とみなした時刻（多くは表示時間帯の外）に予定を作る問題を修正。内部のドラッグと同じく表示時間帯に対応した時刻になる
- 予定を動かしてから元の位置へ戻して離すと、変更のない移動・リサイズが確定され、`onBeforeEventChange`・`resolveRecurringScope`・`onEventChange` が呼ばれる問題を修正（週/日・リソース・月ビューと終日帯）。変更なしとして扱い、これらを呼ばない
- ドラッグ中にビューがアンマウントされる（ビュー切り替え等）と、ドラッグプレビュー（`state.dragPreview`）がストアに残り続ける問題を修正
- 非同期の `onBeforeEventChange` / `onBeforeSelectRange` / `resolveRecurringScope` の解決待ちの間に次のドラッグを始めると、先の操作の完了時に新しいドラッグのプレビューが消える問題を修正
- リソースビューの終日行での列間移動で、複数日にまたがる時間指定の予定のプレビューが `eventConstraint` を判定せず、「有効」と表示されたドロップが確定時に拒否される問題を修正
- マウント後に差し替えた `onEventDoubleClick` / `onEventContextMenu` / `onEventHover` / `onEventHoverEnd` が、予定データが変わるまで反映されない問題を修正（差し替え前の関数が呼ばれ続ける・後から指定したコールバックが呼ばれない）。常に最新のコールバックを呼び、組み込みビューは指定の有無の変化に合わせてリスナーを付け外しする
- メッセージの上書き（`CalendarProvider` の `messages`、`createMessageCatalog` / `resolveMessageCatalog` の `overrides`）で、値が `undefined` のリーフが既定の文言を消し、関数の文言（`month.overflow` など）では描画時に `TypeError` になる問題を修正。`undefined` のリーフは指定していないものとして扱う
- リストビューを 1 日表示（`listDays: 1`）にしたとき、`Toolbar` の見出しとビュー変更の通知が「7月15日〜7月15日」のように同じ日を 2 回並べる問題を修正。1 日表示のリソース・タイムラインビューと同じく日ビューの形式（「2026年7月15日(水)」）にする
- `useRecurrenceRuleEditor` に、レンダーのたびに組み立てた同じ時刻の `Date` を `start` として渡すと、「マウント後の変更は反映されません」の開発時警告が出る問題を修正。`start` は時刻で比べる
- リソースの `parentId` が循環しているとき、循環には含まれない配下のリソースが配列内で先に出現すると、そのリソースがルートに切り離されて親の `hasChildren` が `false` になる問題を修正。強制的にルートにするのは循環に含まれるリソースだけにする
- **[重要]** `useCalendarAnnouncer` の `wrapCallbacks()` を `CalendarProvider` に渡していると、週/日・リソース・タイムラインビューでキーボード（`Enter` / `Space`）から予定を作成しても新しい予定へフォーカスが移らず、作成される予定のタイトルが `CalendarProvider` の `messages.common.untitledEvent` にならない問題を修正（詳細は「変更」の `wrapCallbacks` の項目）
- 終日予定を DST の切替日（1 日が 23・25 時間の日）へ移動したとき、`useCalendarAnnouncer` が「移動しました」ではなく「サイズ変更しました」と通知する問題を修正。`classifyEventChangeVerb` は終日同士の変更を日数で比べる
- **[重要]** マルチタッチで 2 本目以降の指が触れると、新しいドラッグが始まって進行中のドラッグを置き換えたり、ドラッグしていない指の動き・離す操作で進行中のドラッグが更新・確定・中断されたりする問題を修正。ドラッグは最初に触れた指（主ポインタ）だけで行い、進行中のドラッグは自分を始めたポインタのイベントだけに反応する。2 本目以降の指と判定するのは `pointerType` が `'touch'` で `isPrimary` が `false` のイベントで、マウス・ペンや `pointerType` を指定せずに合成したイベント（テストコードの `fireEvent.pointerDown` 等）は `isPrimary` の指定がなくても主ポインタとして扱う
- `dir="rtl"` の配下で、タイムラインビューのポインタ操作（作成・移動・リサイズ・`useExternalDrag` のドロップ）が、画面上の位置と左右が逆の時刻に対応する問題を修正。フォーカス中の予定の `←` / `→` も、全ビューで画面上の向きに従う（`↑` / `↓` は書字方向に依存しない）
- ドラッグ中にオートスクロールやホイール・トラックパッドで表示がスクロールしたとき、ポインタを動かすまでプレビューが元の日時のまま残り、離したときの確定結果と食い違う問題を修正
- 月ビュー・終日行の帯をポインタで押してもフォーカスが移らず、続けて矢印キーなどで操作できない問題を修正（スクロール位置は動かさない）
- **[重要]** フォーカス中の予定を矢印キー・`A` キーで動かすと（移動、別の日・週・リソース・行への付け替え、終日 ⇔ 時間指定の変換）、フォーカスがビュー外（`<body>`）へ落ち、続けてキーボードで操作できなくなる問題を修正（全ビュー）。動かした後の予定の要素へフォーカスを戻す。ポインタのドラッグで動かした場合も、押した予定がフォーカスを持っていれば同じように戻す（[アクセシビリティ: 予定を動かした後のフォーカス](./docs/accessibility.md#予定を動かした後のフォーカス)）
- `useCalendarClipboard` で、イベント個別の `timeZone` を持つ終日イベントを貼り付けるときの制約判定の範囲・`onBeforeSelectRange` に渡す範囲・`PasteRejectedInfo.start` が、作成されるオカレンスの範囲（表示タイムゾーンのその日の 0:00 から）ではなく、イベントのタイムゾーンの 0:00 からになっていた問題を修正。`eventOverlap: false` のとき、重ならない別の日の予定に阻まれたり、重なる予定があるのに貼り付けられたりしていた
- `useCalendarClipboard` の `copy` に、元のイベントが既に削除されているオカレンスを渡すと例外になる問題を修正。何もしない（`useCalendarDuplicate` の `duplicate` と同じ扱い）
- `useCalendarClipboard` の `Ctrl/Cmd+V` での貼り付けで、`onBeforeSelectRange` の `Promise` が失敗すると、どこにも報告されない未処理の失敗になる問題を修正。`callbacks.onError`（未指定なら `console.error`）に渡す
- **[重要]** 「すべての予定」（`scope: 'all'`）で最初以外のオカレンスの日時を変えると（ドラッグでの移動・リサイズ、`updateEvent`）、マスターの `start` / `end` が対象オカレンスの日時そのもので置き換わり、シリーズの開始がそのオカレンスまで飛んで、それより前のオカレンスが消える問題を修正。対象オカレンスが動いた分だけシリーズ全体が動く（「変更」の **[破壊的]** を参照）
- **[重要]** シリーズ全体を動かしたとき（`'all'`、最初のオカレンスを対象にした `'thisAndFollowing'`、RDATE のみのシリーズの分割）に、`exdates`・`rdates`・オーバーライドの `originalStart`・RRULE の `UNTIL` が元の日時のまま残り、削除済みのオカレンスの復活・オーバーライドと元のオカレンスの二重表示・シリーズの終了位置のずれが起きる問題を修正。同じ現地時刻差（終日は同じ日数）だけ動かし、元の値と同じ表記（`Date` / オフセットなしの日時文字列 / 日付のみの文字列）を保つ
- 曜日・日・時刻を固定する RRULE（`FREQ=WEEKLY;BYDAY=MO`、`FREQ=MONTHLY;BYMONTHDAY=15`、`BYHOUR=9` など）を持つシリーズを別の曜日・日・時刻へ動かしても、RRULE が元の曜日・日・時刻を指したままになる問題を修正。パッチが `rrule` を含まない場合、[書き換えられる形](./docs/recurrence.md#シリーズを動かすパッチ) の RRULE は移動先に合わせて書き換える
- 時間指定 ⇔ 終日の切り替えを `'all'` / `'thisAndFollowing'` で適用したとき、`exdates`・`rdates`・`originalStart`・`UNTIL` が切り替え前の形のまま残り、除外・置換が効かなくなる問題を修正
- オーバーライドの `originalStart` を読むタイムゾーンと終日の区分が、展開と更新・削除とで食い違うことがある問題を修正（終日マスターのオーバーライドが `Date` の `originalStart` を持つ場合、オーバーライドだけが `timeZone` を持つ場合など）。どちらも、マスターの終日の区分と「オーバーライドの `timeZone` → マスターの `timeZone` → 表示タイムゾーン」の順で決まるタイムゾーンで読む
- `'thisAndFollowing'` の分割で `COUNT` の残りがない場合（回数を使い切った後の臨時回（RDATE）で分割した場合など）に、`COUNT=0` の RRULE を持つイベントが作られる問題を修正。新しいイベントは `rrule` を持たない
- `'this'` で作られるオーバーライドが、マスターの `overlap`・`constraint` などのフィールドを引き継がない問題を修正。シリーズを表すフィールド（`id`・`start`・`end`・`rrule`・`exdates`・`rdates`・`recurringEventId`・`originalStart`）以外をすべて継承する
- `start` が RRULE に一致せず、最初のオカレンスが `start` より後にあるシリーズで、その最初のオカレンスを `'thisAndFollowing'` の対象にするとシリーズが分割され、オカレンスのない旧シリーズが残る問題を修正。対象より前にオカレンスがなければ、シリーズ全体への更新・削除として扱う
- 繰り返しのスコープを指定した更新で `start` だけを渡し、新しい開始が元の終了以降になる場合に、終了が開始以前のイベント（どのビューにも表示されない）が作られる問題を修正。元の長さを保つ
- `createEvent` / `updateEvent` に日時として解釈できない `start`・`end`・`exdates`・`rdates`・`originalStart` を渡すとそのまま保存され、以後のビューモデル生成と `getOccurrences` がすべて例外になる問題を修正。保存せずに、イベント ID とフィールド名を含む `Error` を投げる
- ICS 取り込みの `RECURRENCE-ID;RANGE=THISANDFUTURE` で、`DTSTART` が分割点と異なる（日時をずらす）分割のとき、マスターから引き継ぐ `EXDATE`・`RDATE`・`UNTIL` と RRULE の曜日が元の日時のまま残る問題を修正。分割点以降のすべてのオカレンスが同じだけ動いたシリーズになる
- `truncateRRule` が、打ち切り位置より前にルール由来のオカレンスが 1 つもない RRULE の `UNTIL` を、元の `UNTIL` より後の日時で置き換えることがある問題を修正。`UNTIL` で既に終わっているルールと臨時回（RDATE）を持つシリーズを、臨時回を対象に `'thisAndFollowing'` で更新・削除すると、ルールの期間が延びて元のシリーズにないオカレンスが現れていた。打ち切り後の `UNTIL` が元の `UNTIL` より後になることはない
- 月・年単位の RRULE（「毎月 n 日」「毎月第 n ○曜日」「毎年 m 月 n 日」と、`BY*` で日を固定しない `FREQ=MONTHLY` / `YEARLY`）を持つシリーズを `'all'` / `'thisAndFollowing'` で別の日へ動かすと、同じ日数だけ動かした `start`・`exdates`・`rdates`・`originalStart`・`UNTIL` が、月の日数の違いで動かした後のオカレンスの日からずれる問題を修正（最初のオカレンスが失われる、除外が別の回に当たらなくなる、対象オカレンスが移動先の日付からずれる）。対象オカレンスが動いた暦の月数と月内の位置（日、または第 n ○曜日）で動かす（[月・年単位の繰り返しを動かす](./docs/recurrence.md#月年単位の繰り返しを動かす)）
- シリーズを動かすパッチによる RRULE の書き換え（`BYDAY`・`BYHOUR` / `BYMINUTE` / `BYSECOND`・`UNTIL`）が、対象オカレンス自身の時刻を基準にしていた問題を修正。RRULE のオカレンスと異なる時刻の臨時回（`rdates`）を対象にした場合や、`start` が `BYHOUR` と一致しないシリーズで、曜日・時刻・除外が別の回に対応していた。RRULE のオカレンスの時刻を基準にする
- RRULE に一致しない臨時回（`rdates`）を対象にした `'thisAndFollowing'` の更新で、新シリーズの RRULE が臨時回の曜日・時刻から数え直され、元のシリーズの周期・曜日・時刻とずれる問題を修正。新シリーズは対象の臨時回（`rdates`）と、それより後の元のシリーズのオカレンス（後続の `rdates`・`exdates`・オーバーライドを含む）を引き継ぐ
- `'thisAndFollowing'` の更新・削除で、対象より前のオカレンスがすべて `exdates` で除外済みの場合に、オカレンスのない旧シリーズが残る問題を修正。対象を最初のオカレンスとして扱う（更新はシリーズ全体の更新、削除はシリーズの削除になる）
- シリーズを動かした結果 `start` が夏時間の切り替えで存在しない現地時刻に当たる場合に、`exdates`・`originalStart`・`UNTIL` が繰り上がる前の時刻のまま残り、除外・置換が効かなくなる問題を修正。繰り上がった後の実際の現地時刻に合わせて動かす
- `recurringEventId` だけを持ち `originalStart` を持たないイベントに、シリーズを動かす `'all'` / `'thisAndFollowing'` の更新が `originalStart` を書き込み、独立していたイベントがシリーズのオカレンスを置き換えるようになる問題を修正
- 時間指定のイベント・オカレンスに `{ allDay: true }` だけを指定すると（`start` / `end` を含まないパッチ）、時刻付きの `start` / `end` のまま終日扱いになり、どのビューにも表示されなくなる問題を修正。終日の範囲は、時間指定の範囲がかかっていた日すべてになる（スコープなしの更新と 3 つのスコープで共通）
- `end` を持たないシリーズ（長さが既定値のもの）に、繰り返しのスコープを指定して `start` だけを渡したときの長さが、スコープによって異なる問題を修正。`'this'` は元の終了を保つため長さが変わり（前の日へ動かすと 1 日以上の長さになる）、`'thisAndFollowing'` / `'all'` は既定の長さのまま動いていた。3 つのスコープとも、既定の長さのまま開始だけが動く

### 機能

- ICS 取り込み（`eventsFromIcs` / `eventsFromIcsWithIssues`）が `DURATION` に対応。`DTEND` のない VEVENT は `DTSTART` に `DURATION` を加算した値が `end` になる
- ICS 取り込みのオプションに `resolveTimeZone` を追加。IANA タイムゾーン ID として無効な `TZID`（Outlook が出力する Windows のタイムゾーン名等）を、アプリ側の対応表で IANA タイムゾーン ID に読み替えて取り込める
- `updateOptions` の `allDayMaxEvents` / `timelineMaxLanes` に `null` を渡すと「無制限」へ戻せる
- `CalendarView` から各ビュー固有の props を渡せるように追加: `renderTimeGridOverflowLabel` / `timeGridOverflowButtonProps` / `renderResourceOverflowLabel` / `resourceOverflowButtonProps` / `listEstimateItemHeight` / `listSectionItemWindowThreshold` / `onListVisibleRangeChange` / `resourceColumnWidth` / `resourceOverscan` / `onResourceVisibleRangeChange` / `timelineEstimateRowHeight` / `timelineOverscan` / `timelineOverscanDays` / `onTimelineVisibleRangeChange`
- `parseRecurrenceRule` の非対応理由コード（`RecurrenceUnsupportedReason`）に `monthlyByMonthDayOutOfRange` / `countOutOfRange` を追加。`jaMessages` / `enMessages` に対応する文言を追加

### 変更

- 繰り返しの展開（`expandRecurrence`、`getOccurrences`、各ビューモデル）にかかる時間が、シリーズの開始からの経過年数に依存しなくなった。10 年前に始まった毎日の予定の 1 日分の展開は約 9.4 ms から約 0.03 ms になる（`COUNT` を持つルールと、`FREQ=MINUTELY` + `BYHOUR`、`FREQ=SECONDLY` + `BYHOUR` / `BYMINUTE` のルールは従来どおり開始から数える）
- `previousOccurrenceStart` / `truncateRRule` と、それを使う `'thisAndFollowing'` の更新・削除にかかる時間が、シリーズの開始からの経過年数に依存しなくなった。10 年前に始まった毎日の予定を「これ以降」で動かす・削除する処理は約 34 ms から約 0.3 ms、5 年前に始まった毎時の予定では約 410 ms から約 0.6 ms になる（`COUNT` を持つルールは、回数の数え直しに従来どおり開始からの回数に比例した時間がかかる）
- `getOccurrences(range)` は、イベント一覧・表示タイムゾーン・`defaultEventMinutes`・`range` が変わらない間は展開し直さず、同じ配列（`readonly`）を返す
- タイムゾーンのオフセット計算をゾーンごとにキャッシュし、現地時刻への変換（`getWallClock` / `fromWallClock` と、それを使う展開・ビューモデル生成）を高速化。イベント 10,000 件（うち繰り返し 1,000 件）での最初のビューモデル生成は、週ビューで約 206 ms から約 54 ms、月ビューで約 362 ms から約 124 ms、年ビューで約 1,420 ms から約 400 ms になる（Node.js 22 での計測）
- イベントが変わらない再計算（`refresh()`、リソースの折りたたみ、表示だけに関わるオプション変更）でオカレンスを展開し直さなくなった。同じ 10,000 件で `refresh()` 後のビューモデル生成は、週ビューで約 207 ms から約 3 ms になる
- **[破壊的]** `updateEvent(id, patch, { scope: 'all', occurrenceStart })`（`updateEventIn` / `moveOccurrenceIn` の `'all'` も同じ）は、`patch` の `start` / `end` / `allDay` をマスターの値ではなく**対象オカレンスの新しい範囲**として扱い、対象オカレンスが動いた分だけシリーズ全体を動かす（`title` などの日時以外のフィールドは従来どおりマスターにそのまま適用される）。影響: 最初以外のオカレンスを対象に指定して、マスターに設定したい `start` / `end` をそのまま渡していたコード（対象が最初のオカレンスの場合の結果は変わらない）。移行: マスターのフィールドをそのまま置き換えるには、`target` を省略して `updateEvent(id, patch)` を呼ぶ
- **[破壊的]** `useCalendarAnnouncer` の `wrapCallbacks` は `onSelectRange` を定義・上書きしなくなった。`onSelectRange` を渡さなければ戻り値にも含まれず、既定の即時作成はビュー（ドラッグ系フック）が行い、その確定を `onEventCreate` のラップで通知する。これまでは `wrapCallbacks` が常に `onSelectRange` を定義して即時作成を自分で行っていたため、ビューは「アプリが作成を引き受けた」とみなし、作成後のフォーカス移動を行わなかった。影響: 戻り値の `onSelectRange` を自分で呼んで予定を作成していたコード（自作ビューなど）は、`onSelectRange` が未指定のときに `api.createEvent` を呼び、`onEventCreate` に `{ event, changes, selection }` を渡すようにする。`messages.common.untitledEvent` を `useCalendarAnnouncer` の `messages` にだけ渡していた場合は、`CalendarProvider` の `messages` に渡す

### パッケージング・CI

- 依存から `date-fns` を削除（タイムゾーン計算は `@date-fns/tz` のみを使用）
- dist にバンドルする `rrule` から、このライブラリが使わない自然言語変換（`RRule` の `toText` / `fromText`）と `RRuleSet` / `rrulestr` を取り除いた。利用側のバンドルに載るライブラリ寄与分が gzip で約 5 KB 小さくなる。`pnpm bundle:check` は、取り除いた部分がバンドルに含まれないことと、ソースがその API を使っていないことも検証する

## [0.2.0] - 2026-07-30

npm への初回公開バージョン。全面監査（8 観点の並列レビューと逆説的検証）に
基づく修正・拡張。

### 修正

- **[重要]** 終日繰り返し予定のスコープ変更を日付キーと暦日数で処理するように修正。イベント TZ と表示 TZ が異なる場合の `this` / `thisAndFollowing` の対象日ずれと、DST 開始・終了日に 24 時間固定加算でオカレンスが消失・短縮される問題を解消
- **[重要]** RRULE を持たず RDATE のみを持つ予定を変更層でも繰り返しとして扱い、`this` / `thisAndFollowing` / `all` の更新・削除・移動スコープを正しく適用。有限の RDATE 集合を分割点の前後へ振り分ける処理を追加
- 仮想化リソース／タイムラインでフォーカス中の予定を表示窓外へスクロールした際、pinned DOM は残るもののブラウザフォーカスが失われる問題を修正
- デモの予定色を白文字との組み合わせで WCAG AA を満たす濃色パレットへ変更し、ダークテーマでもカスタム予定色の文字コントラストを維持
- **[重要]** 週/日ビューのキーボード削除（Delete/Backspace）が `editable: false` を無視して予定を削除する問題を修正
- **[重要]** オーバーライドオカレンスの日時解釈を展開時と同じ「イベント TZ → マスター TZ → 表示 TZ」のフォールバック順に統一。マスターに明示 TZ がありオーバーライドが TZ を持たない外部同期パターンで、分割点・EXDATE が数時間ずれる問題を修正
- **[重要]** rrule（CJS-only）を dist にバンドルし、バンドラなしの Node ESM から import すると読み込み時に失敗する問題を修正
- **[重要]** `useCalendar` に `getServerSnapshot` を追加し、SSR（`renderToString` / Next.js）で例外になる問題を修正
- Escape キャンセル直後のネイティブ click による `onEventClick` 誤発火を抑制
- **[重要]** `eventOverlap` の重なり判定が画面に描画されていないオカレンス（`slotMinTime`/`slotMaxTime` の表示時間帯外・表示範囲外）を見逃す問題を修正。ブロッカーをビューモデルからの事前収集ではなく `api.getOccurrences` による正規のオカレンス展開から収集するように変更し、終日イベントの移動や矢印キーによる表示外への移動でも二重予約を防止する。展開結果はイベント集合・表示タイムゾーン・対象範囲（表示範囲∪候補の日単位範囲）が変わらない限りキャッシュされ、ドラッグ中の毎 pointermove ではメモリ上の絞り込みだけを行う（文字列日付＋イベント個別 `timeZone` の 10,000 件で実測: キャッシュなし約 213ms/回 → ヒット時約 0.14ms/回）
- 週・リスト・複数日タイムライン・複数月の期間タイトルの区切り記号が `〜` 固定だった問題を修正。`messages.common.rangeSeparator` に従うようになり、`locale: 'en-US'` では `July 12–July 18` 形式になる。`formatRangeTitle` / `formatViewTitle` は第 4 / 第 6 引数に `rangeSeparator: string` が必須（破壊的変更）
- `resolveRecurringScope` が reject した場合にドラッグプレビューが残留する問題を修正（try/finally + `onError` 通知）
- `pointercancel` 未処理によりタッチ中断後にドラッグが復帰しない問題を修正
- リストビューで長さ 0 のオカレンス（リマインダー等）が表示されない問題を修正
- 値が変わらない設定操作（同じ timeZone・同一イベント配列参照・空パッチ等）で不要な再通知が発生する問題を修正
- **[重要]** 繰り返しの「この予定のみ」編集・削除（`updateEvent` / `deleteEvent` の `scope: 'this'`、`moveOccurrenceIn` の長さ解決）で、あるオーバーライドの移動先の時刻が別オカレンスの本来の開始時刻（`originalStart`）と偶然一致すると、無関係なオーバーライドを誤って書き換える／削除してしまう問題を修正。`originalStart` を持つオーバーライドは常に `originalStart` の一致でのみ判定し、現在の `start` へのフォールバックは行わないようにした
- **[重要]** オーバーライドイベントが `timeZone` を省略した場合、展開結果に表示タイムゾーンで誤解釈される問題を修正。展開時の `originalStart` 解釈と同じ「イベント TZ → マスター TZ → 表示 TZ」の 3 段フォールバックを、オーバーライド自身の `start`/`end` の解釈にも適用した。`resolveOccurrence` に任意の `master` パラメータを追加し、同じフォールバックを外部からも利用できるようにした
- `moveOccurrenceIn` で `newEnd` を省略しつつ `allDay` を変換（時間指定 ⇔ 終日）すると、変換前の実ミリ秒差がそのまま新しい長さに使われ意図せず複数日にまたがることがある問題を修正。終日化はちょうど 1 日、時間指定化は `defaultEventMinutes` を既定の長さとして使うようにした（ドラッグ操作は常に `newEnd` を明示するため、UI 上の挙動への影響はない）
- **[重要]** `useCalendar` が初期 `onRangeChange` を React のレンダー中（SSR 含む）に同期実行する問題を修正。マウント後の effect で登録し、直後に現在の表示範囲を 1 回通知するようにした（`createCalendar` 直接利用時の「作成直後に同期発火」は不変）
- **[重要]** `initialDate` / `goTo` の `Date` や `events` / `resources` / `businessHours` 等の配列を呼び出し側が後から変更すると、通知なしに内部状態・キャッシュ・表示が矛盾する問題を修正。入力・公開境界で複製し、イベント/リソースオブジェクト自体は「渡した後・受け取った後に変更しない」ことを公開仕様として明記した
- コールバックなしで作成した後に `updateOptions` で `onRangeChange` を登録すると、直後のイベント・リソース変更が範囲変更として誤通知される問題を修正
- 終日イベントの `end <= start`（終了が開始以前）が 1 日イベントに補正されて表示される問題を修正。時間指定イベントと同様、単発・RRULE・RDATE・オーバーライドの全経路でオカレンスを生成しない
- デフォルトテーマに残っていた、実装が出力しない `[data-koyomi="month-events"]` セレクタを削除（CSS セレクタと実装の `data-koyomi` 属性の突き合わせテストを追加）
- **[重要]** 月ビュー・週/日ビュー（時間グリッド）の aria-label 内の時刻表記、および月ビューの単日時間指定セグメントの既定表示内容（`'H:mm タイトル'`）が `hourCycle: 'h23'` 固定で、`locale: 'en-US'` でも常に 24 時間制になる問題を修正。時間軸目盛り（`formatSlotLabel`）・時間指定イベントの既定表示内容（`formatClockLabel`）と同様に locale の慣習に追従する（`ja` は表示不変、`en-US` では 12 時間制 AM/PM になる）
- **[重要]** `CalendarEvent.timeZone` に不正な IANA タイムゾーン ID を指定すると、`createEvent`/`updateEvent` の patch・`setEvents`・`updateOptions({ events })`・`createCalendar` の初期 `events` のすべての経路で `Error` を投げるように修正。無効な値が `fromWallClock` の無言 NaN を経由し、該当イベントが全ビューから静かに消える問題を解消
- **[重要]** `useCalendarClipboard` の `paste` が、宣言的制約（`eventOverlap`/`eventConstraint`/`businessHours`）と `onBeforeSelectRange` の判定を経ずにイベントを作成する問題を修正。`calendar.api.createEvent` を呼ぶ前にこれらを判定し、拒否された場合は新オプション `onPasteRejected` で通知する（`callbacks`（`onBeforeSelectRange` のみ受け付け）を新規追加。`paste` の戻り値型は `CalendarEvent | null` から `CalendarEvent | null | Promise<CalendarEvent | null>` に拡張）
- タイムラインの week/month スケールの日番号目盛りが、ロケールの数字体系（`ar` のアラビア・インド数字等）に追従せず常に半角アラビア数字のままになる問題を修正

### 機能

- **年・複数月・リソース・タイムラインビュー**（すべて opt-in）: `YearView`（12 ヶ月分のミニ月グリッド）、`MultiMonthView`（`multiMonthCount` ヶ月分の月グリッドを縦に連結）、`ResourceView`（1 日・列 = リソース）、`TimelineView`（横 = 時間・行 = リソース）を追加。`CalendarResource` 型、`resources` / `unassignedLane` / `multiMonthCount` / `timelineDays` オプション、`getResources` / `setResources` API を追加。低レベルフック `useResourceGridDrag` / `useTimelineDrag` を追加。`Toolbar` / `useCalendarShortcuts` は `views` prop・オプションで対象ビューを opt-in できる（既定は月・週・日・リストのままで、既存利用者の見た目・挙動は不変）。キーボードショートカット `Y`（年）/ `Q`（複数月）/ `R`（リソース）/ `L`（タイムライン）を追加
- **リストの仮想化**: 可視範囲の日セクションだけを描画する `VirtualListView`（opt-in）と、ビュー非依存の縦方向ウィンドウイングのプリミティブ `useVirtualizer` を追加。大量の予定・長期間表示での DOM 肥大を抑える。高さは利用者 CSS が所有し（`[data-koyomi-virtualized]`）、`role="list"`/`listitem` と件数入り `aria-label` を付与。既定の `ListView`（全件描画）は不変
- **リサイズ拡張**: 時間グリッドの上端リサイズ（開始時刻）、月ビュー・終日行の帯の左右端リサイズ（開始日・終了日）
- **終日 ⇔ 時間指定のドラッグ変換**: 週/日ビューで終日行と時間グリッドをまたいでドラッグすると相互に変換
- **キーボードのみでの予定操作**: 矢印キーでの移動（±snap 分 / ±1 日 / ±7 日）、Shift+矢印でのリサイズ、日セルの Enter/Space 作成
- **RDATE 対応**: `CalendarEvent.rdates` によるパターン外オカレンスの追加（シリーズ分割時の振り分けも対応）
- **iCalendar（ICS）入出力**: `eventsToIcs` / `eventsFromIcs`（React 非依存の `core/ics`）を追加。終日（`VALUE=DATE`）・イベント TZ（`TZID`）・`RRULE`/`EXDATE`/`RDATE`・オーバーライド（`RECURRENCE-ID`）に対応し、折り返し・エスケープは RFC 5545 準拠。UNTIL は「イベント TZ の現地時刻」と UTC 表記を相互変換し、`STATUS:CANCELLED` のオーバーライドはマスターの `exdates` に取り込む。非対応構文（VTIMEZONE 定義・EXRULE・`VALUE=PERIOD` 等）の扱いは docs/ics.md に明記
- **hiddenWeekdays オプション**: 月・週ビューの列から任意の曜日を除外（週末非表示等）
- **現在時刻線の追従**: `CalendarApi.refresh()` と `useCalendar` の `refreshSeconds`
- **新コールバック**: `onEventDelete`（削除通知）、`onError`（エラー通知）。`onOverflowClick` に非表示オカレンス一覧（第 2 引数）を追加
- **スロット**: `MonthView.renderDayCell`、`TimeGridView.renderDayHeader`、`ListView.renderDayHeader`（`CalendarView` からも転送可能）
- **ドラッグ中のオートスクロール**（時間グリッド）、ドラッグ起点への `touch-action: none`（デフォルトテーマ）
- **アクセシビリティ**: 月ビューに WAI-ARIA grid ロール、日セルに完全な日付の `aria-label` と `aria-current="date"`、フォーカスリング
- **RTL 対応**: コンポーネントの位置決めを論理プロパティ（`insetInlineStart`）化、テーマ CSS を論理プロパティで記述
- **パフォーマンス**: `Intl.DateTimeFormat` のキャッシュ、ビュー行・列・イベントの `memo` 化。時間グリッド（`time-grid-layout.ts`）・帯（`band-layout.ts`）のレーン/列割当アルゴリズムを、同一時間帯に多数の予定が重なる場合の計算量 O(n²) からほぼ線形に改善。週ビューの日別振り分け（`time-grid-view.ts`）も二分探索によるスイープに変更し重複走査を削減（出力結果・挙動は変更なし）
- **公開 API 追加**: `SegmentResizeHandleProps`（`useDayDrag` の帯リサイズハンドル props 型）、`timeAtTimelineOffset`（タイムラインの表示分→日時変換）、`startOfMonthInZone` / `addMonthsInZone`（月単位の日付ユーティリティ）
- **テーマ**: CSS 変数 `--koyomi-now-color`（現在時刻線の色。既定 `#ea4335`）を追加。週/日ビューの曜日ラベルに `data-koyomi="timegrid-weekday"` を追加（月・年ビューの曜日ラベルと同様のスタイルフック）。ボタン/見出しのブラウザ既定リセットのセレクタを `data-koyomi` 属性を持つ要素に限定し、`renderDayCell` 等でユーザーが差し込む独自の button/見出し要素へ波及しないようにした（見た目・詳細度は変更なし）
- **複数タイムゾーン軸**: `timeAxisZones` オプションで週/日ビューにセカンダリタイムゾーンの時間軸を並べて表示（Google カレンダー相当。DST 切替日も日単位で正確）
- **「+N 件」のポップオーバー基盤**: `onOverflowClick` に表示中オカレンス一覧（第 3 引数）を追加、`overflowButtonProps` で `aria-haspopup` / `aria-expanded` 等を付与可能に（ポップオーバー UI 自体はアプリ側実装）
- **外部ドラッグ受け入れ**: `useExternalDrag` フックと `ExternalDropInfo` 型を追加。カレンダー外の DOM 要素からのドラッグを日時・リソースへ解決して `onExternalDrop` で通知（FullCalendar の Draggable 相当。イベント作成はアプリ側）。対応ビューは月・週/日（時間グリッド＋終日行）・リスト（日セクション）・複数月（日セル）・リソース・タイムライン（年ビューのみ非対応）
- **イベントの複製とコピー&ペースト**: core の純粋関数 `buildOccurrenceCopy`（コピー）/ `placeEventInputAt`（貼り付け先日時への配置）/ `pasteEventIn`（貼り付け）/ `duplicateEventIn`（複製）と `WithChanges` 変種（`CreateEventMutationResult`。undo 用の `EventChangeEntry` 付き）、および `Ctrl/Cmd+C`（フォーカス中の予定をコピー）・`Ctrl/Cmd+V`（フォーカス中の日付セルへ貼り付け）を opt-in で配線する `useCalendarClipboard` フックを追加。繰り返しイベントのコピーはシリーズ全体ではなく当該オカレンスの単発化（Google カレンダーのコピーと同じ扱い）。`history` オプションに `useCalendarHistory` の戻り値を渡すと貼り付けが undo/redo の対象になる
- **リソース/タイムラインの仮想化**: `VirtualResourceView` / `VirtualTimelineView` を追加（可視レーンのみ描画、フォーカス保持、`scrollToResource` / `scrollToRow`）。`useVirtualizer` を水平軸・`viewportPadding` 対応に拡張
- **ISO 週番号**: `showWeekNumbers` オプションで月・週ビューに `data-koyomi-week-number` 属性を出力（`isoWeekNumberInZone` / `isoWeekNumberOfWeek` / `parseTimeOfDay` を公開）
- **営業時間**: `businessHours` オプションで週/日・リソースビューのスロットに `data-koyomi-business-hours` 属性、タイムラインに `timeline-business-hours` 帯を出力
- **中央メッセージカタログ**: ビルトインコンポーネント・フックの全文言（ボタンの表示文字列・「+N 件」・空状態・イベントや日セクションの aria-label・繰り返しルールの説明文/検証エラー・読み上げ通知の文面）を単一の `MessageCatalog`（`react/locales`）に集約。`CalendarOptions.locale` の言語サブタグで `jaMessages`/`enMessages`（同梱）を自動選択し（未対応言語は `ja` にフォールバック）、`CalendarProvider` の `messages` prop（`MessageCatalogOverrides`）でグループ単位に部分上書きできる。`resolveMessageCatalog` / `jaMessages` / `enMessages` / `MessageCatalog` / `MessageCatalogOverrides` / `EventChangeVerb` / `classifyEventChangeVerb` を公開。既定即時作成のタイトルは `messages.common.untitledEvent` で差し替え可能。時間グリッドの時刻軸目盛り（`formatSlotLabel`）はロケールの慣習（12/24 時間制）に追従する
- **undo 基盤**: `onEventChange` / `onEventDelete` に影響イベントの before/after 一覧（`changes: EventChangeEntry[]`）を追加。`updateEventInWithChanges` 等の core 関数と `CalendarApi.updateEvent/deleteEvent` の戻り値でも取得可能
- **適用前フック**: `onBeforeEventChange` / `onBeforeSelectRange` / `onBeforeEventDelete`（`boolean | Promise<boolean>`、false で不適用・通知なし。FullCalendar の eventAllow/selectAllow 相当＋キーボード削除の確認用途）。`EventChangeProposal` 型を公開
- **既定挙動の差し替え**: `onDayNumberClick`（日番号クリックの day ビュー遷移を置き換え。省略時は従来どおり）
- **読み上げ文言のカスタマイズ**: イベントの aria-label（`messages.common.eventAriaLabel`）、年ビューの日セルの件数文言・aria-label（`messages.year.dayCount`/`dayAriaLabel`）、リストビューの日セクションの aria-label（`messages.list.dayAriaLabel`）、`Toolbar` のビュー切替グループの aria-label（`messages.toolbar.viewsGroup`）を中央メッセージカタログから解決するように変更（固定日本語文言を解消）
- **通知の拡充**: `onEventDoubleClick` / `onEventContextMenu` / `onEventHover` / `onEventHoverEnd`（未指定時はリスナー自体を付けない）、core の `onRangeChange`（表示範囲変更通知。FullCalendar の datesSet 相当）
- **React 非依存エントリ**: `@koyomi-cal/react/core`（`createCalendar`・ビューモデルビルダー・タイムゾーン/繰り返しユーティリティを React なしで利用可能）
- **ビュー利便性**: `CalendarView` に `virtualizeResource` / `virtualizeTimeline`、`TimeGridView.renderAllDayEvent`、`ResourceView`/`VirtualResourceView.renderAllDayItem` を追加
- **月ビューの修正**: 「+N 件」ボタンを帯と重ならない最下部の予約領域へ配置（クリック不能バグの解消）、週行の高さが `dayMaxEvents` に追従（`--koyomi-month-lanes`）
- **繰り返しルールエディタ**: RRULE 文字列を構造化状態（`RecurrenceRuleState`）として編集する `useRecurrenceRuleEditor` フックと、基盤となる `core/recurrence-editor`（`parseRecurrenceRule` / `validateRecurrenceRuleState` / `buildRecurrenceRuleString`）を追加。対応範囲は `FREQ=DAILY/WEEKLY/MONTHLY/YEARLY`・`INTERVAL`・`BYDAY`（週の曜日集合／月の第 n 曜日）・`BYMONTHDAY`（単一値）・`COUNT`/`UNTIL` のみで、範囲外の指定は unsupported として元の RRULE 文字列を保持する。検証エラー・非対応理由は機械可読なコード（`RecurrenceValidationIssue`/`RecurrenceUnsupportedReason`）で返り、`useRecurrenceRuleEditor` の `locale`/`messages` オプションで文言・言語を切り替え可能
- **undo/redo 履歴マネージャ**: `createEventHistory` / `useCalendarHistory` を追加。`EventChangeEntry[]` を「1 操作 = 1 履歴単位」で管理し、`applyEventChangeEntries` / `applyEventChangeEntriesWithApplied`（`core/mutations`）で undo/redo を適用する（適用は `setEvents` 経由のため `onEventsChange` を発火させない）。`EventChangeEntry.index` により削除の取り消し・作成のやり直しで元の配列位置へ復元される。外部同期とのドリフトで 1 件も適用できなかった場合は `false` を返してそのエントリを履歴から破棄し、一部のみ適用できた場合は適用できたエントリだけが反対のスタックへ移る（移るエントリの `index` は適用時点の実際の位置へ更新され、部分ドリフト後の undo→redo 往復でも並び順が復元される）。`useCalendarHistory` は Ctrl/Cmd+Z 等のキーボードショートカットに opt-in で対応
- **aria-live 通知フック**: `useCalendarAnnouncer` を追加。予定の移動・リサイズ・既定即時作成・削除の確定後、および `announce: { viewChange: true }` を指定した場合はビュー・基準日・表示範囲の変更後（`calendar` への内部購読で検知）に、`calendar` の `locale` に連動した中央メッセージカタログの文言を aria-live リージョンへ通知する（`messages` オプションで部分上書き可、`classifyEventChangeVerb` でイベント変更種別をロケール非依存に判定）
- **時間グリッドの表示時間帯制限と初期スクロール位置**: `slotMinTime`/`slotMaxTime` オプションで週/日ビュー・リソースビューの表示時間帯を制限できるように。`TimeGridView`/`ResourceView`/`VirtualResourceView` に初期スクロール位置の `initialScrollTime` prop と、`ref` 経由の命令的 API `scrollToTime` を追加
- **宣言的な重なり・配置制約**: `eventOverlap`/`eventConstraint` オプション（イベント個別には `CalendarEvent.overlap`/`constraint`）で、予定の重なり・ドロップ先を宣言的に制限できるように。違反するドラッグプレビューは `data-koyomi-invalid` 属性と `--koyomi-invalid-color` で示される
- **タイムラインのズーム粒度**: `timelineScale`（`'hour' | 'day' | 'week' | 'month'`）でタイムラインビューの横軸の目盛り粒度を切り替え可能に。`'hour'` 以外では週/月単位のヘッダーグループ（`TimelineHeaderGroup`）に切り替わり、ドラッグ・キーボード操作も日単位スナップになる
- **リソースの階層グルーピング**: `CalendarResource.parentId` でタイムラインビューのリソースを親子ツリーとして表示し、`CalendarApi.toggleResourceCollapsed` で折りたたみ可能に（`initialCollapsedResourceIds` で初期状態を指定）。リソースビューは対象外（常にフラット）
- **キーボードでの作成（Enter/Space）**: 週/日ビュー（時間グリッド）・リソースビュー・タイムラインビューの空き列/行が Tab 順に入り（`tabIndex=0`、アクセシブルネーム付き）、Enter/Space で `slotMinTime` 起点（タイムラインは表示範囲先頭）・`defaultEventMinutes` 分（日系スケールは 1 日分）の時間指定予定を作成する。ポインタ作成と同じ制約判定・適用前フックが適用され、既定即時作成の確定後は新規予定へフォーカスが移る
- **キーボードでの終日⇔時間指定変換（A キー）**: 週/日ビューでフォーカス中の予定に A キー（大文字小文字とも）を押すと、時間指定は開始日 1 日分の終日へ、終日は開始日の表示時間帯開始（`slotMinTime`）から `defaultEventMinutes` 分の時間指定へ変換する（ドラッグによる変換と同じ制約判定・適用前フック・繰り返しスコープ解決）。`useDayDrag` に opt-in の `keyboardTimedConversion` オプションを追加（`TimeGridView` が指定。月・複数月ビューでは A キーは何もしない）
- **削除後のフォーカス管理**: キーボード削除（Delete/Backspace）確定後、フォーカスが自動的に次の予定 → 前の予定 → （月・複数月ビュー／週・日ビューの終日セルのみ）近くの日セルへ移る（時間グリッド本体・リソースビュー・タイムラインビューには移動先の候補がないため何もしない）
- **リソース・タイムラインビューの終日⇔時間指定変換**: リソースビューに終日行 ⇔ 列本体の変換ドラッグ（ドロップ先列のリソース割当に変更）を追加し、リソース/タイムラインビューのフォーカス中の予定に A キーによる終日 ⇔ 時間指定変換を追加（タイムラインは終日の帯が時間指定の帯と同一レーン空間に表示されるため変換ドラッグは提供せず A キーのみ）
- **onEventCreate コールバック**: `onSelectRange` 省略時の既定即時作成が確定した後に呼ばれる `onEventCreate`（`EventCreateInfo` 型。`event`/`changes`/`selection`）を追加。`changes` は `useCalendarHistory` の `push` にそのまま渡せるため、既定即時作成も undo 対象にできる
- **操作拒否の通知**: `onOperationRejected`（宣言的制約 `eventOverlap`/`eventConstraint` 違反、または `onBeforeEventChange`/`onBeforeSelectRange`/`onBeforeEventDelete` が `false` を返した場合の拒否確定時に呼ばれる。`OperationRejection` 型（action/reason/occurrence）を公開）。`useCalendarAnnouncer` は既定でこの拒否も aria-live 通知し（`announce.rejection`、既定 `true`）、4 フックを経由しない経路向けに `announceOperationRejected` を手動呼び出し用に公開
- **イベントの複製フック**: `useCalendarDuplicate` を追加。オカレンスを複製元と同じ日時のまま新しいイベントとして作成する（繰り返しイベントのオカレンスの複製は単発化）。`history` を渡すと undo/redo の対象になる
- **複数月ビューの週番号**: `MultiMonthView`（複数月ビュー）が `showWeekNumbers`（ISO 8601 週番号表示）に対応し、月ビュー・週ビューと同様に `data-koyomi-week-number` 属性を出力する
- **タイムライン行内レーンの上限**: `timelineMaxLanes` オプション（opt-in）でタイムラインビューの行内に表示する最大レーン数を制限できるように。超過分は行末の「+N 件」バッジに集約される（`TimelineItem.hidden`・`TimelineRow.overflowCount`/`hiddenItems` を追加）
- **リソースビューのセカンダリタイムゾーン軸**: `timeAxisZones` オプションがリソースビューの時間軸にも適用され、週/日ビューと同様に複数タイムゾーンの時間軸を並べて表示できるように（`ResourceViewModel.timeAxes`/`ResourceViewDay.timeAxes` を追加）
- **リストビューのセクション内ウィンドウ描画**: `VirtualListView` が、1 日の予定件数が `sectionItemWindowThreshold`（既定 50）を超える日セクションでもセクション内でウィンドウ描画を行い、可視範囲＋overscan のイベント行だけを描画するように（`estimateItemHeight`/`sectionItemWindowThreshold` props を追加）
- **可視範囲通知の全仮想化ビュー対応**: `VirtualListView`/`VirtualResourceView` に `onVisibleRangeChange` を追加（`VirtualTimelineView` と同じ流儀）。可視範囲のデータだけを増分取得する遅延読込に使える
- **仮想化ビューの集合サイズ属性**: `VirtualListView`/`VirtualTimelineView`/`VirtualResourceView` に、可視窓分の要素しか DOM に存在しなくてもスクリーンリーダーが全体の集合サイズ・絶対位置を把握できるよう ARIA 属性を追加（`VirtualListView` の日セクションに `aria-setsize`/`aria-posinset`、`VirtualTimelineView` の grid に `aria-rowcount`/`aria-rowindex`、`VirtualResourceView` の grid に `aria-colcount`/`aria-colindex`）
- **iCalendar 部分取り込み**: `eventsFromIcsWithIssues(ics)` を追加。VEVENT 単位の不正（DTSTART 欠落・無効な TZID・解釈できない日時値/RRULE）はその VEVENT だけをスキップして `IcsImportIssue`（`index`/`uid`/`summary`/`message`）として収集し、残りの VEVENT は取り込む。`eventsFromIcs` の挙動（全体を Error として投げる）は変更なし
- **ICS のシリーズ分割インポート**: `RECURRENCE-ID;RANGE=THISANDFUTURE` を「これ以降」のシリーズ分割として取り込む（旧系列は UNTIL 打ち切り、新系列は COUNT 残数を引き継ぐ独立イベント。分割点以降のオーバーライド・EXDATE・RDATE は新系列へ付け替え。`STATUS:CANCELLED` との組み合わせは「これ以降の削除」。マスターが同じ ICS 内にない場合は単一オカレンスのオーバーライド）
- **weekStartsOn と RRULE WKST の接続**: 繰り返しルールエディタの `weekStartsOn` と RRULE の `WKST` を接続（月曜以外の `weekStartsOn` で `WKST` を明示出力、一致する明示 `WKST` を受理、`useRecurrenceRuleEditor` は `CalendarProvider` の `weekStartsOn` に自動連動）
- **Toolbar のカスタマイズ用 render prop**: `Toolbar` に `renderTitle`/`renderNavButtonContent`/`renderViewButtonContent` を追加。タイトル・today/prev/next ボタン・ビュー切替ボタンの内側の内容をカスタマイズできる（外側の要素・`data-koyomi-*` 属性・`aria-*` 属性・クリック配線は保持される）

### 変更

- **[破壊的]** 対応 React を 19 系のみに変更（`peerDependencies` を `react` / `react-dom` `^19.0.0` へ。React 18 では利用できない）
- **[破壊的]** `VirtualResourceView` / `VirtualTimelineView` の `forwardRef` を廃止し、`ref` を通常の props として受け取るように変更（`<VirtualResourceView ref={handleRef} />` という利用側の書き方は不変。型は `ForwardRefExoticComponent` から素の関数コンポーネント＋ `ref` prop になる）
- **[破壊的]** コンポーネントごとの文言・aria-label 系 props を全廃し、`CalendarProvider` の `messages` prop（中央メッセージカタログ）に一本化。以下を削除:
  - `Toolbar` の `labels` prop・`ToolbarLabels` 型（文言は `messages.toolbar` へ）
  - `MonthView` / `MultiMonthView` の `overflowLabel`・`eventAriaLabel`（`messages.month.overflow`/`messages.multiMonth.overflow`・`messages.common.eventAriaLabel` へ）
  - `ListView` / `VirtualListView` の `allDayLabel`・`emptyLabel`・`eventAriaLabel`・`dayAriaLabel`（`messages.list.allDay`/`empty`/`dayAriaLabel`・`messages.common.eventAriaLabel` へ）
  - `YearView` の `dayCountLabel`・`dayAriaLabel`（`messages.year.dayCount`/`dayAriaLabel` へ）
  - `ResourceView` / `VirtualResourceView` の `unassignedLabel`・`emptyLabel`・`eventAriaLabel`（`messages.resource.unassigned`/`empty`・`messages.common.eventAriaLabel` へ）
  - `TimelineView` / `VirtualTimelineView` の `unassignedLabel`・`emptyLabel`・`cornerLabel`・`eventAriaLabel`・`resourceToggleAriaLabel`（`messages.timeline.unassigned`/`empty`/`corner`/`resourceToggleAriaLabel`・`messages.common.eventAriaLabel` へ）
  - `TimeGridView` の `eventAriaLabel`（`messages.common.eventAriaLabel` へ）
  - `CalendarView` の文言転送 props 19 個（`monthOverflowLabel`・`monthEventAriaLabel`・`listAllDayLabel`・`listEmptyLabel`・`listEventAriaLabel`・`listDayAriaLabel`・`yearDayCountLabel`・`yearDayAriaLabel`・`multiMonthOverflowLabel`・`multiMonthEventAriaLabel`・`resourceUnassignedLabel`・`resourceEmptyLabel`・`resourceEventAriaLabel`・`timelineUnassignedLabel`・`timelineEmptyLabel`・`timelineCornerLabel`・`timelineEventAriaLabel`・`timelineResourceToggleAriaLabel` 等）
  - 英語文言プリセット `enUsLabels` / `EnUsLabels` 型（言語切り替えは `CalendarOptions.locale` に `'en'` 系タグを指定する方式へ）
  - `CalendarOptions.defaultEventTitle`（`messages.common.untitledEvent` へ移設。`ResolvedCalendarOptions` からも削除）
  - `core/recurrence-editor` の `describeRecurrenceRule`（文言化は `@koyomi-cal/react` のメッセージカタログ `catalog.recurrenceEditor.describeRule` へ移設。`RecurrenceValidationIssue` は `{ field; message: string }` から `{ field; code }` の判別ユニオンへ、`ParsedRecurrenceRule` の `unsupported.reason` は `string` から `RecurrenceUnsupportedReason` へ型を変更）
  - `useRecurrenceRuleEditor` の `describeRule` オプション（`locale`/`messages` オプションへ置き換え。`unsupported.reason` の型変更に伴い `unsupported` に `message: string` を追加、`errors` の要素も `RecurrenceValidationIssue & { message: string }` に変更）
  - `useCalendarAnnouncer` の `messages` オプションの型を `AnnouncerMessages` から `MessageCatalogOverrides` に変更（`AnnouncerMessages` / `AnnouncerFormatterContext` 型は削除。文言関数のシグネチャが `(データ, 既定文言, ctx)` から、整形済みの日時範囲ラベル・リソース名・変更種別（`EventChangeVerb`）を直接受け取る形に変更）
- **[破壊的]** `core/timezone.ts` の `formatSlotLabel` に `locale` 引数を追加（必須）。`ja` の出力（ゼロ埋め 24 時間表記）は不変
- `updateOptions` の引数型を `CalendarOptionsPatch` に変更。`initialView` / `initialDate` は作成時専用のため型レベルで除外され（0.1.0 では実行時に黙って無視されていた）、`onEventsChange` / `onRangeChange` に `null` を渡すと登録済みコールバックを解除できる
- `CalendarApi.notifyRangeChange()` を追加（現在のビュー・基準日・表示範囲を差分に関わらず即時通知。React 層の初期通知にも使用）
- `useCalendar` の `events` がマウント後に変更された場合、開発ビルドで一度だけ警告を表示
- `getResizeHandleProps` の `data-koyomi-resize-handle` の値が `'true'` から `'start' | 'end'` に変更

### パッケージング・CI

- Playwright による Chromium / Firefox / WebKit の実ブラウザ E2E を追加。ポインタ・実タッチ入力、表示切替、ショートカット、RTL／多言語、仮想化スクロールとフォーカス保持、ライト／ダークの axe WCAG 2.0 A/AA 検査を CI で実行
- `exports` に `default` 条件、`engines`（Node >= 20.19）を追加
- CI にカバレッジ計測・publint・arethetypeswrong・pack スモークテスト（素の Node での import 検証）を追加
- バンドルしている `rrule` の第三者ライセンス通知（`THIRD_PARTY_NOTICES.md`）を tarball に同梱し、`rrule` を `dependencies` から外した（実行時はバンドルのみを使うため、利用者のインストールから重複コピーがなくなる）
- カバレッジに下限（全体と `src/core/` の個別下限）を設定し、CI で強制
- CI を Node 20.19.0（下限）と Node 24（最新 LTS）の 2 レグ構成に拡張。用語チェック・デモのビルド・CJS `require()` を含む pack スモークテストを追加し、publint / arethetypeswrong のバージョンを固定
- 開発時ビルドに使う esbuild を 0.28.1 以上へ固定（GHSA-g7r4-m6w7-qqqr の解消。配布物への影響はない）
- `publishConfig.provenance` を `true` に変更し、npm 公開物に provenance 証明（ビルド元の
  リポジトリ・ワークフローの検証可能な来歴）を添付する
- Playwright ベースの性能ベンチマークスイート（`bench/`、`pnpm bench`）を追加。デモの
  本番ビルドを対象に、代表構成（1,000/10,000 イベント × 100/1,000 リソース × 仮想化
  3 ビュー）の初回描画時間と連続スクロール中のフレーム時間を計測し、実測値を
  [docs/performance.md](./docs/performance.md) に記録。CI には最重量構成を粗い閾値と
  比較する性能リグレッション検出（`pnpm bench:ci`）を追加
- デモに件数可変（スライダー）の「ストレステスト」パターン（`#/stress`）を追加。
  イベント件数 × リソース件数 × ビューを URL のクエリと同期し、ベンチマークと
  データ生成コードを共有して初回描画時間をその場で計測できる
- dist を単一ファイルへの平坦化から 1 ソースモジュール = 1 ファイルの ESM 出力へ
  変更し、利用側バンドラの tree-shaking 粒度をモジュール単位に改善（月ビューのみを
  import する最小アプリのライブラリ寄与分で gzip 50.2 KB → 44.1 KB。公開 API・
  import 経路は不変で、`./theme.css` エントリの実体パスのみ
  `dist/theme/default.css` に変更）
- バンドルサイズ検証（`pnpm bundle:check`）を追加。最小アプリ（月ビューのみ /
  全ビュー）をビルド済み dist に対してバンドルし、未使用ビューの除外とライブラリ
  寄与分の gzip サイズ閾値を CI で検証する

### ドキュメント

- 採用判断に必要な情報を整備:
  バージョニング運用ポリシー（[docs/versioning.md](./docs/versioning.md)）、パフォーマンス
  指針（[docs/performance.md](./docs/performance.md)）、コントリビューションガイド
  （[CONTRIBUTING.md](./CONTRIBUTING.md)）、セキュリティポリシー
  （[SECURITY.md](./SECURITY.md)）、Issue テンプレートを新設
- 繰り返し予定（[docs/recurrence.md](./docs/recurrence.md)）に EXRULE・複数 RRULE
  （RRULESET 相当）が非対応であることと、代替手段（`exdates` への事前展開）を明記
- API リファレンス（[docs/api.md](./docs/api.md)）冒頭にユースケース別の導入マップを追加
- はじめに（[docs/getting-started.md](./docs/getting-started.md)）に「初期値としてのみ
  有効な props」の一覧表を追加
- スクリーンリーダー実機検証（NVDA/VoiceOver）の計画書を追加
  （[docs/internal/a11y-screen-reader-verification.md](./docs/internal/a11y-screen-reader-verification.md)）
- パフォーマンス（[docs/performance.md](./docs/performance.md)）にバンドルサイズと
  tree-shaking の実測値（import 範囲別のライブラリ寄与分と、常に含まれる固定費の
  内訳）を記録。API リファレンス・はじめにへ import 経路の説明を追加

## [0.1.0] - 2026-07-08

初回リリース。

### 機能

- **ビュー**: 月・週・日・リストの 4 ビューと切り替え、前後移動・「今日」ナビゲーション
- **イベント**: 単発・終日・複数日・日跨ぎイベント、色・場所・説明・任意データ（`extendedProps`）、`editable` 制御
- **繰り返し**: RFC 5545 RRULE（rrule ベース）、EXDATE、オーバーライド、「この予定のみ / これ以降のすべての予定 / すべての予定」の編集・削除スコープ
- **インタラクション**: ドラッグでの予定作成・移動・下端リサイズ（時間グリッド）、日単位ドラッグ（月・終日行）、クリック作成、Escape キャンセル、Google カレンダー準拠のキーボードショートカット（M/W/D/A/T/J/K/N/P/C）
- **タイムゾーン**: 表示タイムゾーンの切り替え、イベントごとのタイムゾーン、DST 対応（深夜 0:00 切替ゾーンを含む）
- **ヘッドレス**: `data-koyomi-*` 属性によるスタイルフック、CSS 変数でカスタマイズ可能なデフォルトテーマ（ダークモード対応）、プロップゲッター型のフック（`useTimeGridDrag` / `useDayDrag`）による完全カスタム UI
- **アクセシビリティ**: イベント要素の日本語 `aria-label`、キーボード操作（Enter/Space/Delete）、`aria-pressed` によるビュー状態

### 開発

- Vitest による 600 件超のテスト（TDD）、Biome、strict TypeScript、日本語 TSDoc・ドキュメント完備
