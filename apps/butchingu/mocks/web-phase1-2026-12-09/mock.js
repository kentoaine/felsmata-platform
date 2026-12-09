/* ブッチング WEB フェーズ1 モックの動き。通信はしない。保存もしない（読み直すと初期の状態に戻る）。
 * 例外は3つだけ: 選んだチーム、コンディションの「表示の案」、チームごとの Slack の接続の状態（コネクタの画面で
 * 変えたもの）を localStorage に持ち、ページをまたいで保つ。localStorage が使えないとき（file:// の一部のブラウザ）は、
 * リンクに付けた ?team= と ?slack= で保つ（?slack= は、いまのチームの値だけ）。
 *
 * 参加直後の見本だけ、メンバーB の視点で開く（join.html から ?as=b&joined=<範囲>）。そのあいだは
 * ページ内のリンクにも as と joined を付けて保つ。それ以外はメンバーA の視点。
 *
 * 状態は body の data-variant-<名前> 属性に持つ。
 *   data-set="名前:値"           押すと状態を変える。「;」で複数を順に変える
 *   data-when="名前:値 値"       状態が値のどれかのときだけ表示する。「;」で条件を重ねる
 *   data-mark="名前:値"          状態が値のとき is-on を付ける
 *   data-disabled-when="名前:値" 状態が値のとき、無効の見た目にして操作できなくする
 *   input[data-state=名前]       ラジオ・スイッチと状態を結ぶ
 *   data-requires=ID             そのチェックが入るまで無効
 *   data-requires-when=ID        data-requires を、そのスイッチがオンのときだけ求める
 *   data-requires-input=ID       その欄が空のあいだ無効
 *   data-requires-change=名前    状態が最初の値から変わるまで無効
 *   data-open=ID / data-close    モーダルの開閉
 *   data-copy=ID                 その欄の文字をコピーする。できたときだけ 2 秒「コピーしました」、
 *                                できなかったときは 2 秒「コピーできませんでした」
 *   data-copied-set="名前:値"    コピーできたときだけ、その状態に変える（「コピーしました」の代わり）
 *   data-focus=ID                押すと、その欄にフォーカスを移す
 *   data-joined-link             参加直後の見本へのリンク。選んだ共有範囲を付ける
 *   data-flash=文言              押すと 2 秒だけ文言を変える
 *   data-rebase=名前             data-flash のあと、その状態を新しい最初の値にする
 *   data-rebase-now=名前         押したらすぐ、その状態を新しい最初の値にする
 *   data-icon=名前               先頭にインラインの SVG アイコンを入れる（下の ICONS）
 *   data-hash-pane               ページの #share / #ai-consent / #account で、pane の状態を決める（settings.html）
 *   data-tabpanel                タブのパネル。data-when が同じタブと aria-controls で結ぶ。タブは左右の矢印で移る
 *   data-requires-order="A B"    日付の欄 A が B より後のあいだ無効。data-order-warning="A B" はそのあいだだけ出す
 *   data-muripo-send             無理ぽAI の「送る」。見本「送るまでに投稿先が変わった」では、1回目は送らず新しい送り先を見せる
 *   details.mock-switch          上端の帯の「モックの切り替え」。そのページの未決の案と見本（data-set）をまとめる。外を押す・Esc で閉じる
 *
 * サイドバー:
 *   data-nav=名前                左のナビを描く。名前は いまのページの項目（state／tasks／meetings／members／connectors）
 *   data-me                      左下の「あなた」のボタンと、設定・共有設定・ログアウトのメニュー
 *   data-team-switch / data-team-button / data-team-menu  左上のチームの切り替え
 *   data-team-field=name|mark|count|channel|workspace|invite  いまのチームの値を入れる
 *   data-render=名前             いまのチームのダミーデータから中身を作る（下の RENDERERS）
 *   body[data-team-share]        共有設定の初期値を、いまのチームでの自分の範囲にする
 *
 * 会議と無理ぽAI（meetings.html）:
 *   data-render="meetings"       今日の会議のカード（時刻順）。各カードに「参加予定」と「無理ぽ」
 *   data-attend=会議ID           「参加予定」。押すと、その会議に参加予定の表示にする（保存しない）
 *   data-muripo-meeting=会議ID   「無理ぽ」。その会議を選んだ状態で、送り先の段階に入る（空なら会議を選ばずに入る）
 *   data-muripo-meeting-field=名前  選んだ会議の値（title／time／count）を入れる
 *   data-muripo-start=ID|meeting  その相手で文面を作り始める。入口は startWriting の1つだけで、
 *                                 そこで判定（Jev の見本 data-variant-judgesample）・機能フラグ・同意を毎回確かめる
 *                                 （同意の画面を通ったかには頼らない）。判定はフラグにかかわらず毎回行い（要件 Q18、
 *                                 決定 2026-12-10）、許可しないときは自動で作らない
 *   data-muripo-consent / data-muripo-template / data-muripo-again / data-muripo-skip
 *   data-step-head               段階が変わったとき、その段階の見出しにフォーカスを移す
 */
(function () {
  'use strict';

  var body = document.body;
  var baseline = {};
  var lastFocus = null;
  var inertDuringModal = [];
  var taskFilter = { type: 'all', state: null, who: 'all' };

  /* ---------- 架空のデータ ---------- */

  var TEAM_KEY = 'butchingu-mock-team';
  var VIEW_KEY = 'butchingu-mock-view';
  var SLACK_KEY = 'butchingu-mock-slack';
  var params = new URLSearchParams(window.location.search);
  var YOU = params.get('as') === 'b' ? 'b' : 'a';

  var LEVELS = {
    good: { word: '余裕あり', chip: 'chip-action', rank: 2 },
    steady: { word: 'いつもどおり', chip: 'chip-blue', rank: 1 },
    low: { word: '余裕は少なめ', chip: 'chip-lavender', rank: 0 }
  };

  /* 言葉は apps/felsmata/ios/FELSMATA/Health/ConditionAxis.swift と同じ。段階の境目も同じ（70 以上が high、mid の下限は睡眠・回復 50、予定 40）。 */
  var AXES = [
    { key: 'sleep', short: '睡眠', title: '睡眠', midFloor: 50, words: { high: '長め', mid: '基準付近', low: '短め' }, down: '睡眠が短め', up: '睡眠が長め' },
    { key: 'recovery', short: '回復', title: '回復の傾向', midFloor: 50, words: { high: 'ふだんより高め', mid: 'ふだん並み', low: 'ふだんより低め' }, down: '回復の傾向がふだんより低め', up: '回復の傾向がふだんより高め' },
    { key: 'schedule', short: '予定', title: '予定の余裕', midFloor: 40, words: { high: 'ゆとりあり', mid: 'ゆとり少なめ', low: 'ゆとりほぼなし' }, down: '予定のゆとりがほぼない', up: '予定にゆとりがある' }
  ];

  var BAND_CHIP = { high: 'chip-action', mid: 'chip-neutral', low: 'chip-lavender' };

  var TYPES = {
    urgent: { name: '緊急', chip: 'chip-lavender' },
    homework: { name: '宿題', chip: 'chip-blue' },
    regular: { name: '定例', chip: 'chip-action' },
    other: { name: 'その他', chip: 'chip-neutral' }
  };

  var STATE_WORD = { todo: '未着手', doing: '実行中', done: '完了' };

  var SCOPE_WORD = { hidden: '非公開', overall: '総合の段階だけ', axes: '軸の段階も' };

  /* 参加直後の見本で、本人が参加の画面で選んだ範囲。メンバーA の視点では null。 */
  var JOINED = null;
  if (YOU === 'b') {
    JOINED = Object.prototype.hasOwnProperty.call(SCOPE_WORD, params.get('joined')) ? params.get('joined') : 'hidden';
  }

  /* 今日のコンディション。1人の今日は、どのチームから見ても同じ。
     非公開の人と、今日の記録がない人は null（サーバーが返さない前提）。 */
  function today(score, level, sleep, recovery, schedule, at) {
    return { score: score, level: level, sleep: sleep, recovery: recovery, schedule: schedule, at: at };
  }
  var PEOPLE = {
    a: { name: 'メンバーA', today: today(62, 'steady', 58, 61, 45, '8:12') },
    b: { name: 'メンバーB', today: today(41, 'low', 38, 55, 30, '7:40') },
    c: { name: 'メンバーC', today: today(78, 'good', 74, 70, 80, '9:05') },
    d: { name: 'メンバーD', today: null },
    e: { name: 'メンバーE', today: null },
    f: { name: 'メンバーF', today: today(81, 'good', 76, 72, 74, '9:30') },
    g: { name: 'メンバーG', today: today(55, 'steady', 52, 49, 66, '8:55') },
    h: { name: 'メンバーH', today: today(74, 'good', 71, 70, 77, '10:02') },
    i: { name: 'メンバーI', today: today(44, 'low', 62, 47, 22, '7:15') },
    j: { name: 'メンバーJ', today: today(60, 'steady', 68, 64, 52, '9:48') },
    k: { name: 'メンバーK', today: null },
    l: { name: 'メンバーL', today: null },
    m: { name: 'メンバーM', today: null }
  };

  function member(id, role, scope) {
    return { id: id, role: role, scope: scope };
  }
  /* start は開始日（任意）、due は期限（任意）。どちらも「月/日」。開始日がないタスクは、タイムラインで期限の日に点で出る。 */
  function task(title, scope, type, who, state, due, start) {
    return { title: title, scope: scope, type: type, who: who, state: state, due: due || null, start: start || null };
  }
  /* 今日の会議。時刻は「時:分」。link は会議リンク（ビデオ会議の URL）があるか。出どころは未決（要件 Q20）。 */
  function meeting(id, start, end, title, who, link) {
    return { id: id, start: start, end: end, title: title, who: who, link: link };
  }

  var TEAMS = [
    {
      id: 'seminar', name: '架空ゼミ 第3班', mark: 'ゼ', token: 'mock-token-0000',
      slack: { on: false, workspace: '架空ワークスペース', channel: '#mock-team-notify' },
      members: [member('a', 'owner', 'axes'), member('b', 'member', 'axes'), member('c', 'member', 'overall'), member('d', 'member', 'hidden'), member('e', 'member', 'axes')],
      tasks: [
        task('中間発表のスライド（架空）', 'team', 'urgent', ['a', 'b'], 'doing', '12/11', '12/7'),
        task('参考文献の一覧づくり（架空）', 'team', 'homework', [], 'todo', '12/15', '12/10'),
        task('週次の進み具合の共有（架空）', 'team', 'regular', ['c'], 'todo', '12/12'),
        task('会場の予約の確認（架空）', 'team', 'other', ['d'], 'done', '12/8', '12/7'),
        task('発表後のふりかえりのまとめ（架空）', 'team', 'homework', ['b', 'e'], 'todo', '12/18', '12/14'),
        task('議事録のひな形づくり（架空）', 'team', 'other', ['e'], 'todo'),
        task('第2章の下書き（架空）', 'personal', 'homework', ['a'], 'doing', '12/14', '12/8'),
        task('アンケートの集計（架空）', 'personal', 'homework', ['b'], 'todo', '12/16', '12/14'),
        task('発表の練習（架空）', 'personal', 'other', ['a'], 'todo', '12/10')
      ],
      meetings: [
        meeting('s2', '13:00', '14:00', '週次の進み具合の共有（架空）', ['a', 'b', 'c'], true),
        meeting('s1', '9:30', '10:00', '朝の進み具合の確認（架空）', ['a', 'b', 'c', 'd', 'e'], true),
        meeting('s3', '16:00', '16:30', '中間発表の打ち合わせ（架空）', ['a', 'b'], false)
      ]
    },
    {
      id: 'product', name: '架空プロダクト班', mark: 'プ', token: 'mock-token-0001',
      slack: { on: true, workspace: '架空ワークスペース', channel: '#mock-product-notify' },
      members: [member('f', 'owner', 'axes'), member('a', 'member', 'overall'), member('g', 'member', 'axes')],
      tasks: [
        task('画面の文言の見直し（架空）', 'team', 'urgent', ['a', 'f'], 'doing', '12/10', '12/8'),
        task('問い合わせの整理（架空）', 'team', 'homework', ['g'], 'todo', '12/12', '12/10'),
        task('週次の振り返り（架空）', 'team', 'regular', ['f'], 'todo', '12/11'),
        task('用語集の更新（架空）', 'team', 'other', [], 'todo', '12/18', '12/15'),
        task('試作の記録（架空）', 'personal', 'homework', ['a'], 'doing', '12/13', '12/9')
      ],
      meetings: [
        meeting('p1', '11:00', '11:30', '画面の文言の読み合わせ（架空）', ['f', 'a', 'g'], true),
        meeting('p2', '15:00', '15:45', '週次の振り返り（架空）', ['f', 'a', 'g'], false)
      ]
    },
    {
      id: 'circle', name: '架空サークル 企画', mark: 'サ', token: 'mock-token-0002',
      slack: { on: true, workspace: '架空ワークスペース2', channel: '#mock-circle-plan' },
      members: [member('h', 'owner', 'overall'), member('a', 'member', 'hidden'), member('i', 'member', 'axes'), member('j', 'member', 'axes'), member('k', 'member', 'hidden'), member('l', 'member', 'overall')],
      tasks: [
        task('新歓の会場候補の整理（架空）', 'team', 'urgent', ['h', 'i'], 'doing', '12/10', '12/7'),
        task('告知文の下書き（架空）', 'team', 'homework', ['a'], 'todo', '12/14', '12/11'),
        task('定例の議事メモ（架空）', 'team', 'regular', ['j'], 'done', '12/8'),
        task('備品の確認（架空）', 'team', 'other', [], 'todo', '12/16', '12/14'),
        task('予算表の確認（架空）', 'personal', 'other', ['i'], 'todo', '12/15')
      ],
      meetings: [
        meeting('c1', '12:15', '12:45', '会場候補の相談（架空）', ['h', 'a', 'i'], true),
        meeting('c2', '18:00', '19:00', '新歓の企画会議（架空）', ['h', 'a', 'i', 'j'], false)
      ]
    },
    {
      id: 'study', name: '架空勉強会', mark: '勉', token: 'mock-token-0003',
      slack: { on: false, workspace: '架空ワークスペース', channel: '#mock-study' },
      members: [member('a', 'owner', 'overall'), member('m', 'member', 'hidden')],
      tasks: [
        task('第4回の資料の準備（架空）', 'team', 'homework', ['a'], 'doing', '12/12', '12/9'),
        task('読む範囲の分担（架空）', 'team', 'regular', ['m'], 'todo', '12/11'),
        task('感想の共有（架空）', 'personal', 'other', ['a'], 'todo', '12/10')
      ],
      meetings: [
        meeting('t1', '19:30', '21:00', '第4回 勉強会（架空）', ['a', 'm'], true)
      ]
    },
    {
      id: 'created', name: '架空研究会', mark: '研', token: 'mock-token-0004', justCreated: true,
      slack: { on: false, workspace: '架空ワークスペース', channel: '#mock-new-team' },
      members: [member('a', 'owner', 'hidden')],
      tasks: [],
      meetings: []
    }
  ];

  /* ---------- アイコン（インラインの SVG。線の色は currentColor） ---------- */

  var ICONS = {
    state: '<path d="M5 20v-6M12 20V8M19 20V4"/>',
    tasks: '<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M8.5 12.5l2.5 2.5 4.5-5.5"/>',
    muripo: '<path d="M5 4.5h14a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-8l-4.5 3.5v-3.5H5a2 2 0 0 1-2-2v-8a2 2 0 0 1 2-2z"/><path d="M9 10.5h6"/>',
    members: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6"/><circle cx="17" cy="9" r="2.5"/><path d="M17.5 14c2.4.3 4 2 4 4.5"/>',
    connectors: '<path d="M9 3v5M15 3v5M7 8h10v3a5 5 0 0 1-10 0V8zM12 16v5"/>',
    settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
    share: '<path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
    logout: '<path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M10 16l-4-4 4-4M6 12h10"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
    send: '<path d="M21 3L10 14M21 3l-7 18-4-7-7-4 18-7z"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16v4z"/>',
    link: '<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>',
    board: '<rect x="3" y="4" width="5" height="16" rx="1.5"/><rect x="10" y="4" width="5" height="11" rx="1.5"/><rect x="17" y="4" width="4" height="7" rx="1.5"/>',
    timeline: '<path d="M3 6h9M7 12h13M5 18h8"/>',
    back: '<path d="M15 6l-6 6 6 6"/>',
    person: '<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-7 8-7s8 2.6 8 7"/>',
    meeting: '<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
    lock: '<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    video: '<rect x="3" y="6.5" width="12.5" height="11" rx="2"/><path d="M15.5 10.5l5-3v9l-5-3"/>',
    leave: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M14 16l4-4-4-4M18 12H8"/>'
  };

  function icon(name, extra) {
    return '<svg class="ico' + (extra ? ' ' + extra : '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">' + ICONS[name] + '</svg>';
  }

  /* ---------- 保存（チームと表示の案だけ） ---------- */

  function readStored(key) {
    try {
      return window.localStorage.getItem(key);
    } catch (error) {
      return null;
    }
  }

  function writeStored(key, value) {
    try {
      window.localStorage.setItem(key, value);
      return true;
    } catch (error) {
      return false;
    }
  }

  function findTeam(id) {
    for (var i = 0; i < TEAMS.length; i += 1) {
      if (TEAMS[i].id === id) return TEAMS[i];
    }
    return null;
  }

  function hasMember(t, id) {
    return t.members.some(function (m) { return m.id === id; });
  }

  /* 「チームを作る」の直後の見本（justCreated）は、そのチームを開いているときだけ一覧に出す。 */
  var team = findTeam(params.get('team')) || findTeam(readStored(TEAM_KEY));
  var myTeams = TEAMS.filter(function (t) {
    return hasMember(t, YOU) && (!t.justCreated || t === team);
  });
  if (!team || myTeams.indexOf(team) === -1) team = myTeams[0];
  writeStored(TEAM_KEY, team.id);

  /* Slack の接続の状態は、コネクタの画面と無理ぽAI の送り先で同じものを見る。
     いまのチームの ?slack= → localStorage のチームごとの値 → チームのダミーデータ、の順。 */
  function storedSlack() {
    var raw = readStored(SLACK_KEY);
    var parsed = null;
    try {
      parsed = raw ? JSON.parse(raw) : null;
    } catch (error) {
      parsed = null;
    }
    return parsed && typeof parsed === 'object' ? parsed : {};
  }

  function isSlackValue(value) {
    return value === 'on' || value === 'off';
  }

  function slackDefault(t) {
    return t.slack.on ? 'on' : 'off';
  }

  var slackNow = isSlackValue(params.get('slack')) ? params.get('slack') : storedSlack()[team.id];
  if (!isSlackValue(slackNow)) slackNow = slackDefault(team);

  function rememberSlack(value) {
    slackNow = value;
    var map = storedSlack();
    map[team.id] = value;
    writeStored(SLACK_KEY, JSON.stringify(map));
  }

  function currentPage() {
    var parts = window.location.pathname.split('/');
    return parts[parts.length - 1] || 'index.html';
  }

  function addParam(path, key, value) {
    return path + (path.indexOf('?') === -1 ? '?' : '&') + key + '=' + value;
  }

  function withTeam(href, teamId) {
    var hashAt = href.indexOf('#');
    var hash = hashAt === -1 ? '' : href.slice(hashAt);
    var path = hashAt === -1 ? href : href.slice(0, hashAt);
    if (!/^[\w-]+\.html(\?|$)/.test(path)) return href;
    var named = /[?&]team=([\w-]+)/.exec(path);
    if (!named) path = addParam(path, 'team', teamId);
    var linkTeam = named ? named[1] : teamId;
    if (linkTeam === team.id && slackNow !== slackDefault(team) && !/[?&]slack=/.test(path)) path = addParam(path, 'slack', slackNow);
    if (JOINED && !/[?&]as=/.test(path)) path = addParam(addParam(path, 'as', YOU), 'joined', JOINED);
    if (/^settings\.html/.test(path)) path = withAiSample(path);
    return path + hash;
  }

  /* 設定画面の「無理ぽAI」へは、いまのページの見本（機能フラグと同意の状態）をそのまま持っていく。
     左下のメニューからでも、その場の同意の案内からでも、同じ状態の同じ区画に着く。 */
  function withAiSample(path) {
    var aiOn = getState('ai') === 'on';
    var consented = getState('consent') === 'yes' || getState('aiconsent') === 'yes';
    if (aiOn && !/[?&]ai=/.test(path)) path = addParam(path, 'ai', 'on');
    if (aiOn && consented && !/[?&]aiconsent=/.test(path)) path = addParam(path, 'aiconsent', 'yes');
    return path;
  }

  function teamHref(href, teamId) {
    var hashAt = href.indexOf('#');
    var path = hashAt === -1 ? href : href.slice(0, hashAt);
    return addParam(path, 'team', teamId) + (hashAt === -1 ? '' : href.slice(hashAt));
  }

  /* リンクの元の行き先を data-href に覚え、チームと Slack の状態を付け直す。 */
  function relink() {
    each('a[href]:not([data-joined-link])', function (a) {
      if (!a.hasAttribute('data-href')) a.setAttribute('data-href', a.getAttribute('href'));
      a.setAttribute('href', withTeam(a.getAttribute('data-href'), team.id));
    });
  }

  /* ---------- データの読み方 ---------- */

  function esc(text) {
    return String(text).replace(/[&<>"]/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c];
    });
  }

  function band(axis, score) {
    if (score >= 70) return 'high';
    return score >= axis.midFloor ? 'mid' : 'low';
  }

  /* 本人が選んだ範囲で絞った「見えるもの」。ここで落としたものは、画面のどこにも出ない。 */
  function view(entry) {
    var person = PEOPLE[entry.id];
    var scope = entry.id === YOU && JOINED ? JOINED : entry.scope;
    var state = scope === 'hidden' ? 'hidden' : person.today ? 'shared' : 'waiting';
    var data = state === 'shared' ? person.today : null;
    return {
      id: entry.id,
      name: person.name,
      label: person.name + (entry.id === YOU ? '（あなた）' : ''),
      initial: entry.id.toUpperCase(),
      you: entry.id === YOU,
      role: entry.role,
      scope: scope,
      state: state,
      today: data,
      axes: data && scope === 'axes'
    };
  }

  function members() {
    return team.members.map(view);
  }

  function byId(id) {
    var list = members();
    for (var i = 0; i < list.length; i += 1) {
      if (list[i].id === id) return list[i];
    }
    return null;
  }

  /* 余裕が少ない順。共有されている人（段階の低い順、同じ段階なら名前の順）、更新待ち、非公開。
     点数は並び順に使わない（段階だけを共有した人の点数が、順番から読み取れないように）。 */
  function sorted() {
    var order = { shared: 0, waiting: 1, hidden: 2 };
    return members().sort(function (x, y) {
      if (order[x.state] !== order[y.state]) return order[x.state] - order[y.state];
      var rank = x.state === 'shared' ? LEVELS[x.today.level].rank - LEVELS[y.today.level].rank : 0;
      return rank !== 0 ? rank : x.name.localeCompare(y.name, 'ja');
    });
  }

  function minutes(at) {
    var p = at.split(':');
    return Number(p[0]) * 60 + Number(p[1]);
  }

  function latest(list) {
    var best = null;
    list.forEach(function (m) {
      if (m.today && (!best || minutes(m.today.at) > minutes(best))) best = m.today.at;
    });
    return best;
  }

  function mean(values) {
    if (!values.length) return null;
    var sum = values.reduce(function (s, v) { return s + v; }, 0);
    return Math.round(sum / values.length);
  }

  function headline(m) {
    var low = AXES.filter(function (a) { return band(a, m.today[a.key]) === 'low'; });
    var high = AXES.filter(function (a) { return band(a, m.today[a.key]) === 'high'; });
    if (low.length) return low.map(function (a) { return a.down; }).join('、');
    if (high.length) return high.map(function (a) { return a.up; }).join('、');
    if (m.today.level === 'low') return 'どの軸も大きくは外れていないが、全体に少し低め';
    if (m.today.level === 'good') return 'どの軸も大きくは外れていないが、全体に少し高め';
    return '大きく外れた軸はなし';
  }

  /* ---------- 部品 ---------- */

  var BARS = '<span class="bars" aria-hidden="true"><i></i><i></i><i></i></span>';
  var gaugeCount = 0;

  function levelHtml(level, size) {
    var info = LEVELS[level];
    var cls = 'level lv-' + level + (size ? ' level-' + size : '');
    if (size === 'lg') return '<span class="' + cls + '">' + BARS + '<span class="level-word">' + info.word + '</span></span>';
    if (size === 'sm') return '<span class="' + cls + '">' + BARS + '<span class="sr-only">' + info.word + '</span></span>';
    return '<span class="' + cls + '">' + BARS + '<span class="chip ' + info.chip + '">' + info.word + '</span></span>';
  }

  function waitingHtml(size, text) {
    var cls = 'level lv-wait' + (size ? ' level-' + size : '');
    if (size === 'lg') return '<span class="' + cls + '">' + BARS + '<span class="level-word">' + text + '</span></span>';
    if (size === 'sm') return '<span class="' + cls + '">' + BARS + '<span class="sr-only">' + text + '</span></span>';
    return '<span class="' + cls + '">' + BARS + '<span class="note-3">' + text + '</span></span>';
  }

  function privateHtml(size) {
    var cls = 'level lv-private' + (size ? ' level-' + size : '');
    if (size === 'lg') return '<span class="' + cls + '"><span class="lock" aria-hidden="true"></span><span class="level-word">非公開</span></span>';
    return '<span class="' + cls + '"><span class="lock" aria-hidden="true"></span><span class="chip chip-muted">非公開</span></span>';
  }

  function statusHtml(m, size) {
    if (m.state === 'shared') return levelHtml(m.today.level, size);
    if (m.state === 'waiting') return waitingHtml(size, size === 'sm' ? '更新待ち' : '最新のデータを待っています');
    return size === 'sm' ? '' : privateHtml(size);
  }

  var LEVEL_TONE = { good: 'tone-good', steady: 'tone-steady', low: 'tone-low' };

  function segHtml(b, axis, wide) {
    return '<span class="seg3' + (wide ? ' seg3-wide' : '') + ' b-' + (b || 'none') + ' ax-' + axis.key + '" aria-hidden="true"><i></i><i></i><i></i></span>';
  }

  function meterHtml(score, tone) {
    return '<span class="meter ' + tone + '" aria-hidden="true"><i style="width:' + score + '%"></i></span>';
  }

  function gaugeHtml(value, label, size) {
    gaugeCount += 1;
    var id = 'gauge-grad-' + gaugeCount;
    var arc = 'M 16 100 A 84 84 0 0 1 184 100';
    var valuePath = value === null ? '' :
      '<path class="gauge-value" d="' + arc + '" pathLength="100" stroke="url(#' + id + ')" style="stroke-dashoffset:' + (100 - value) + '"></path>';
    return '<div class="gauge' + (size ? ' gauge-' + size : '') + '">' +
      '<svg viewBox="0 0 200 108" aria-hidden="true"><defs><linearGradient id="' + id + '" x1="0" y1="0" x2="1" y2="0">' +
      '<stop offset="0" class="stop-magenta"></stop><stop offset="0.35" class="stop-lavender"></stop>' +
      '<stop offset="0.7" class="stop-blue"></stop><stop offset="1" class="stop-action"></stop></linearGradient></defs>' +
      '<path class="gauge-track" d="' + arc + '" pathLength="100"></path>' + valuePath + '</svg>' +
      '<span class="gauge-num tnum">' + (value === null ? '–' : value) + '</span>' +
      '<span class="gauge-label">' + label + '</span></div>';
  }

  function avatarHtml(m, size) {
    return '<span class="avatar' + (size ? ' avatar-' + size : '') + '" aria-hidden="true">' + m.initial + '</span>';
  }

  /* 1つの軸の段階の表示。段階だけの案では3つの区切り、点数ありの案では点数の棒と数字。どちらも下に段階の言葉。 */
  function axisCell(axis, score) {
    var b = band(axis, score);
    var word = axis.words[b];
    return '<span class="axis-stack" title="' + axis.title + ' ' + word + '">' +
      '<span class="axis-cell" data-when="view:level">' + segHtml(b, axis) + '</span>' +
      '<span class="axis-cell" data-when="view:score">' + meterHtml(score, 'ax-' + axis.key) + '<span class="axis-num tnum">' + score + '</span></span>' +
      '<span class="axis-word"><span class="sr-only">' + axis.short + ' </span>' + word + '</span></span>';
  }

  function emptyAxisCell(axis) {
    return '<span class="axis-stack"><span class="axis-cell">' + segHtml(null, axis) + '</span><span class="sr-only">' + axis.short + ' 表示なし</span></span>';
  }

  /* ---------- サイドバー（ナビと、左下のあなた） ---------- */

  /* 項目はアイコン＋いちばん短い言葉。共有設定はここに置かない（左下のあなたから開く設定画面）。 */
  var NAV = [
    { id: 'state', href: 'dashboard.html', word: '状態', icon: 'state', label: 'コンディション' },
    { id: 'tasks', href: 'tasks.html', word: 'タスク', icon: 'tasks', label: 'タスク' },
    { id: 'meetings', href: 'meetings.html', word: '会議', icon: 'meeting', label: '会議（今日の会議と、無理ぽAI での辞退・日程調整）', accent: true },
    { id: 'members', href: 'members.html', word: 'メンバー', icon: 'members', label: 'メンバーと招待リンク' },
    { id: 'connectors', href: 'connectors.html', word: 'コネクタ', icon: 'connectors', label: 'コネクタ（Slack ほか）と通知' }
  ];

  function renderNav(el) {
    var here = el.getAttribute('data-nav');
    el.innerHTML = NAV.map(function (item) {
      return '<a href="' + item.href + '"' + (item.accent ? ' class="nav-accent"' : '') + ' title="' + item.label + '"' +
        (item.id === here ? ' aria-current="page"' : '') + '>' + icon(item.icon) + '<span>' + item.word + '</span></a>';
    }).join('');
  }

  /* 名前と「あなた」を分け、どちらも1行に収める（名前が長いときは名前の方だけを省略する）。 */
  function renderMe(el) {
    var me = PEOPLE[YOU];
    var mail = 'member-' + YOU + '@example.invalid';
    el.innerHTML =
      '<details class="menu menu-up me-menu">' +
      '<summary class="me-button" aria-label="' + esc(me.name) + '（あなた）のメニュー。設定と共有設定" title="' + esc(me.name) + '（あなた）">' +
      '<span class="avatar avatar-me" aria-hidden="true">' + YOU.toUpperCase() + '</span>' +
      '<span class="me-text"><span class="me-line"><span class="me-name">' + esc(me.name) + '</span><span class="me-you">あなた</span></span><span class="me-mail">' + mail + '</span></span>' +
      icon('settings', 'ico-muted') + '</summary>' +
      '<div class="menu-pop me-pop" role="menu">' +
      '<a class="menu-item" role="menuitem" href="settings.html#share">' + icon('share') + '共有設定</a>' +
      '<a class="menu-item" role="menuitem" href="settings.html#ai-consent">' + icon('muripo') + '無理ぽAI の同意</a>' +
      '<a class="menu-item" role="menuitem" href="settings.html#account">' + icon('settings') + '設定</a>' +
      '<hr class="divider team-divider">' +
      '<a class="menu-item" role="menuitem" href="login.html">' + icon('logout') + 'ログアウト</a>' +
      '</div></details>';
  }

  /* ---------- コンディション（dashboard.html） ---------- */

  function renderSummary(el) {
    var list = members();
    var shared = list.filter(function (m) { return m.state === 'shared'; });
    var count = { good: 0, steady: 0, low: 0, rest: list.length - shared.length };
    shared.forEach(function (m) { count[m.today.level] += 1; });
    var avg = mean(shared.filter(function (m) { return m.axes; }).map(function (m) { return m.today.score; }));
    var keys = [
      { key: 'good', name: LEVELS.good.word },
      { key: 'steady', name: LEVELS.steady.word },
      { key: 'low', name: LEVELS.low.word },
      { key: 'rest', name: '非公開・更新待ち' }
    ];
    var legend = keys.map(function (k) {
      var mark = k.key === 'rest' ? '<span class="lock" aria-hidden="true"></span>' : '<span class="dist-key key-' + k.key + '" aria-hidden="true"></span>';
      return '<li class="dist-item">' + mark + '<span class="dist-name">' + k.name + '</span><span class="dist-count tnum">' + count[k.key] + '<span class="dist-unit">人</span></span></li>';
    }).join('');
    var segments = keys.filter(function (k) { return count[k.key] > 0; }).map(function (k) {
      return '<i class="seg-' + k.key + '" style="flex-grow:' + count[k.key] + '"></i>';
    }).join('');
    var label = keys.map(function (k) { return k.name + ' ' + count[k.key] + '人'; }).join('、');
    el.innerHTML =
      '<div class="card-head"><h2 class="card-title">チームの余裕</h2><span class="note tnum">共有 ' + shared.length + '人 / 全 ' + list.length + '人</span></div>' +
      '<div class="summary-body">' +
      '<div class="summary-gauge" data-when="view:score">' + gaugeHtml(avg, '平均') + '</div>' +
      '<ul class="dist-legend">' + legend + '</ul>' +
      '</div>' +
      '<div class="dist-bar" role="img" aria-label="' + label + '">' + segments + '</div>';
  }

  function renderBreakdown(el) {
    var withAxes = members().filter(function (m) { return m.axes; });
    var rows = AXES.map(function (axis) {
      var score = mean(withAxes.map(function (m) { return m.today[axis.key]; }));
      var b = score === null ? null : band(axis, score);
      var word = b ? '<span class="chip ' + BAND_CHIP[b] + '">' + axis.words[b] + '</span>' : '<span class="note-3">—</span>';
      var bar = b
        ? '<span class="axis-bar" data-when="view:level">' + segHtml(b, axis, true) + '</span>' +
          '<span class="axis-bar" data-when="view:score">' + meterHtml(score, 'ax-' + axis.key) + '<span class="axis-num tnum">' + score + '</span></span>'
        : '<span class="axis-bar">' + segHtml(null, axis, true) + '</span>';
      return '<div class="axis-block"><div class="axis-row"><span class="axis-title">' + axis.title + '</span>' +
        '<span class="note tnum">共有 ' + withAxes.length + '人</span>' + word + bar + '</div></div>';
    }).join('');
    el.innerHTML =
      '<div class="card-head"><h2 class="card-title">余裕の内訳</h2></div>' +
      '<div class="rows">' + rows + '</div>' +
      (withAxes.length ? '' : '<p class="note-3">内訳を共有している人はいません。</p>');
  }

  function memberRow(m) {
    var axes;
    if (m.axes) {
      axes = AXES.map(function (a) { return axisCell(a, m.today[a.key]); }).join('');
    } else if (m.state === 'shared') {
      axes = '<span class="axis-span note-3">総合だけを共有</span>';
    } else {
      axes = AXES.map(emptyAxisCell).join('');
    }
    var score = m.axes ? meterHtml(m.today.score, LEVEL_TONE[m.today.level]) + '<span class="axis-num tnum">' + m.today.score + '</span>' : '<span class="note-3">—</span>';
    return '<li><a class="mrow" href="member.html?member=' + m.id + '">' +
      '<span class="mcell-name">' + avatarHtml(m) + '<span class="mname">' + esc(m.label) + '</span></span>' +
      '<span class="mcell-status">' + statusHtml(m) + '</span>' +
      axes +
      '<span class="axis-cell" data-when="view:score">' + score + '</span>' +
      '<span class="note-3 tnum">' + (m.today ? '<time>' + m.today.at + '</time>' : '—') + '</span>' +
      '<span class="chev" aria-hidden="true"></span></a></li>';
  }

  function renderMembers(el) {
    var list = sorted();
    el.innerHTML =
      '<div class="card-head"><div><h2 class="card-title">メンバー</h2><p class="note">余裕が少ない順</p></div>' +
      '<a class="btn btn-secondary btn-sm" href="members.html#invite">' + icon('plus') + 'メンバーを追加</a></div>' +
      '<div class="mhead" aria-hidden="true"><span>メンバー</span><span>状態</span>' +
      AXES.map(function (a) { return '<span>' + a.short + '</span>'; }).join('') +
      '<span data-when="view:score">総合</span><span>更新</span><span></span></div>' +
      '<ul class="mlist">' + list.map(memberRow).join('') + '</ul>';
  }

  function renderJoined(el) {
    if (!JOINED) {
      el.hidden = true;
      return;
    }
    var seen = {
      hidden: 'いまは、ほかのメンバーにあなたの段階は見えません。',
      overall: 'ほかのメンバーには、あなたの総合の段階だけが見えます。',
      axes: 'ほかのメンバーには、あなたの総合と軸の段階が見えます。'
    };
    el.innerHTML =
      '<div class="spread"><div class="stack-sm"><h2 class="card-title">『' + esc(team.name) + '』に参加しました</h2>' +
      '<p class="note">あなたの共有は「' + SCOPE_WORD[JOINED] + '」です。' + seen[JOINED] + '</p></div>' +
      '<a class="btn btn-secondary" href="settings.html#share">' + icon('share') + '共有を変える</a></div>' +
      '<p class="note-3">見本: 参加した直後の、' + PEOPLE[YOU].name + ' の視点です。共有は、左下のあなたの名前から開く「共有設定」でも変えられます。<a class="btn-text btn-text-sm" href="dashboard.html?as=a">メンバーA の視点に戻る</a></p>';
  }

  function renderUpdated(el) {
    var at = latest(members());
    el.textContent = at ? '最終更新 ' + at : '最終更新 —';
  }

  /* ---------- メンバー詳細（member.html） ---------- */

  function selectedMember() {
    var wanted = byId(params.get('member'));
    if (wanted) return wanted;
    var list = sorted();
    for (var i = 0; i < list.length; i += 1) {
      if (!list[i].you) return list[i];
    }
    return list[0];
  }

  function scopeText(m) {
    if (m.scope === 'hidden') return '<span class="note">共有していません</span>';
    if (m.scope === 'axes') {
      return '<span class="note" data-when="view:level">総合の段階と内訳を共有</span><span class="note" data-when="view:score">総合スコアと内訳を共有</span>';
    }
    return '<span class="note">総合の段階だけを共有</span>';
  }

  function renderMemberHead(el) {
    var m = selectedMember();
    document.title = m.name + '｜ブッチング モック';
    el.innerHTML =
      '<div class="inline member-title">' + avatarHtml(m, 'lg') + '<h1 class="page-title">' + esc(m.label) + '</h1></div>' +
      '<div class="inline"><span class="chip chip-neutral">' + (m.role === 'owner' ? '作成者' : 'メンバー') + '</span>' + scopeText(m) + '</div>';
  }

  function renderMemberPicks(el) {
    var current = selectedMember();
    el.innerHTML = sorted().map(function (m) {
      return '<a class="pick" href="member.html?member=' + m.id + '"' + (m.id === current.id ? ' aria-current="true"' : '') + '>' + esc(m.label) + '</a>';
    }).join('');
  }

  function renderMemberDetail(el) {
    var m = selectedMember();
    var note = '<p class="note-3">本人が選んだ共有範囲です。睡眠時間・HRVなどの健康の数値や会議後の感想は表示しません。</p>';
    var html = '<h2 class="card-title">今日</h2>';
    if (m.state === 'hidden') {
      html += privateHtml('lg') + '<p class="note">このメンバーは共有していません。</p>' + note;
      el.innerHTML = html;
      return;
    }
    if (m.state === 'waiting') {
      html += waitingHtml('lg', '最新のデータを待っています') + '<p class="note">前の日の段階は表示しません。</p>' + note;
      el.innerHTML = html;
      return;
    }
    html += '<div class="detail-top">' +
      (m.axes ? '<div data-when="view:score">' + gaugeHtml(m.today.score, '総合', 'md') + '</div>' : '') +
      '<div class="stack-sm">' + levelHtml(m.today.level, 'lg') +
      (m.axes ? '<p>' + headline(m) + '</p>' : '') + '</div></div>';
    if (m.axes) {
      html += '<div class="rows">' + AXES.map(function (axis) {
        var score = m.today[axis.key];
        var b = band(axis, score);
        return '<div class="axis-row axis-row-detail"><span class="axis-title">' + axis.title + '</span>' +
          '<span class="chip ' + BAND_CHIP[b] + '">' + axis.words[b] + '</span>' +
          '<span class="axis-bar" data-when="view:level">' + segHtml(b, axis, true) + '</span>' +
          '<span class="axis-bar" data-when="view:score">' + meterHtml(score, 'ax-' + axis.key) + '<span class="axis-num tnum">' + score + '</span></span></div>';
      }).join('') + '</div>';
    } else {
      html += '<p class="note">軸ごとの段階は共有されていません。</p>';
    }
    html += '<p class="note-3 tnum">更新: <time>' + m.today.at + '</time></p>' + note;
    el.innerHTML = html;
  }

  function dueText(t) {
    return t.due || '期限なし';
  }

  function renderMemberTasks(el) {
    var m = selectedMember();
    var mine = team.tasks.filter(function (t) { return t.who.indexOf(m.id) !== -1; });
    var rows = mine.map(function (t) {
      var type = TYPES[t.type];
      return '<div class="row"><span class="row-grow"><span class="strong">' + esc(t.title) + '</span><span class="chip ' + type.chip + '">' + type.name + '</span>' +
        (t.scope === 'personal' ? '<span class="note-3">個人</span>' : '') + '</span>' +
        '<span class="row-end"><span class="note">' + STATE_WORD[t.state] + '</span><span class="note tnum">' + dueText(t) + '</span></span></div>';
    }).join('');
    var personal = mine.some(function (t) { return t.scope === 'personal'; });
    el.innerHTML =
      '<div class="card-head"><h2 class="card-title">担当しているタスク</h2><a class="btn-text" href="tasks.html">' + icon('tasks') + 'タスクを見る</a></div>' +
      (rows ? '<div class="rows">' + rows + '</div>' : '<p class="empty">担当しているタスクはありません</p>') +
      (personal && !m.you ? '<p class="note-3">個人タスクをほかのメンバーに見せるかは未決です（要件 Q8）。</p>' : '');
  }

  /* ---------- タスク（tasks.html・task-new.html） ---------- */

  function whoName(id) {
    return PEOPLE[id].name + (id === YOU ? '（あなた）' : '');
  }

  function taskAttrs(t) {
    var type = TYPES[t.type];
    var whoText = t.who.length ? t.who.map(whoName).join('、') : '担当なし';
    return ' data-type="' + t.type + '" data-state="' + t.state + '" data-who="' + (t.who.length ? t.who.join(' ') : 'none') + '" data-open="modal-task"' +
      ' data-task-title="' + esc(t.title) + '" data-task-type="' + type.name + '" data-task-type-class="' + type.chip + '"' +
      ' data-task-scope="' + (t.scope === 'team' ? 'チーム' : '個人') + '" data-task-start="' + (t.start || 'なし') + '" data-task-due="' + dueText(t) + '"' +
      ' data-task-who="' + esc(whoText) + '" data-task-state="' + t.state + '" data-task-edit="' + (canChangeState(t) ? 'yes' : 'no') + '"';
  }

  /* 要件 AC-3-05: 個人タスクの状態を変えられるのは本人だけ。 */
  function canChangeState(t) {
    return t.scope === 'team' || t.who.indexOf(YOU) !== -1;
  }

  function passesFilter(type, state, who) {
    return (taskFilter.type === 'all' || type === taskFilter.type) &&
      (!taskFilter.state || state === taskFilter.state) &&
      (taskFilter.who === 'all' || who.indexOf(taskFilter.who) !== -1);
  }

  function taskHtml(t, options) {
    var type = TYPES[t.type];
    var who = t.who.map(byId);
    var people;
    if (!who.length) {
      people = '<span class="avatar avatar-sm avatar-none" aria-hidden="true"></span><span class="note">担当なし</span>';
    } else {
      var avatars = '<span class="avatars">' + who.map(function (m) { return avatarHtml(m, 'sm'); }).join('') + '</span>';
      if (options.levels) {
        people = '<span data-when="levels:off">' + avatars + '</span><span class="who-levels" data-when="levels:on">' +
          who.map(function (m) { return '<span class="who-item">' + avatarHtml(m, 'sm') + statusHtml(m, 'sm') + '</span>'; }).join('') + '</span>';
      } else {
        people = avatars;
      }
      if (options.stateWord) people += '<span class="note">' + options.stateWord + '</span>';
    }
    return '<button class="task" type="button"' + taskAttrs(t) + '>' +
      '<span class="spread"><span class="chip ' + type.chip + '">' + type.name + '</span><span class="task-due">' + dueText(t) + '</span></span>' +
      '<span class="task-title">' + esc(t.title) + '</span><span class="who">' + people + '</span></button>';
  }

  function renderTaskColumn(el) {
    var spec = el.getAttribute('data-col').split(':');
    var scope = spec[0];
    var state = spec[1];
    var list = team.tasks.filter(function (t) {
      return t.scope === scope && t.state === state && (scope === 'team' || t.who.indexOf(YOU) !== -1);
    });
    el.innerHTML = list.length
      ? list.map(function (t) { return taskHtml(t, { levels: scope === 'team' }); }).join('')
      : '<p class="empty">まだありません</p>';
  }

  function renderOthersPersonal(el) {
    var list = team.tasks.filter(function (t) { return t.scope === 'personal' && t.who.indexOf(YOU) === -1; });
    el.innerHTML = list.length
      ? list.map(function (t) { return taskHtml(t, { stateWord: STATE_WORD[t.state] }); }).join('')
      : '<p class="empty">まだありません</p>';
  }

  function renderStateCount(el) {
    var spec = el.getAttribute('data-state-count').split(':');
    el.textContent = team.tasks.filter(function (t) {
      return t.scope === spec[0] && t.state === spec[1] && (spec[0] === 'team' || t.who.indexOf(YOU) !== -1);
    }).length;
  }

  function renderWhoOptions(el) {
    el.innerHTML = '<option value="all">全員</option>' +
      members().map(function (m) { return '<option value="' + m.id + '">' + esc(m.label) + '</option>'; }).join('') +
      '<option value="none">担当なし</option>';
  }

  function renderAssignees(el) {
    el.innerHTML = members().map(function (m) {
      return '<label class="row check"><input type="checkbox"' + (m.you ? ' checked' : '') + '>' + avatarHtml(m) +
        '<span class="row-name">' + esc(m.label) + '</span><span data-when="levels:on">' + statusHtml(m) + '</span></label>';
    }).join('');
  }

  /* ---------- タスクのタイムライン（tasks.html） ---------- */

  /* 見本の期間は 12/7（月）から。今日は 12/9（水）。日の目盛りは 2 週、週の目盛りは 6 週（先の見通し）。 */
  var TL_TODAY = 2;
  var TL_SCALES = {
    day: { days: 14, cols: 14 },
    week: { days: 42, cols: 6 }
  };
  /* 題名の幅の見積もり。目盛りの列がいちばん狭いとき（幅 1100px の画面で約 560px）を基準にし、1字 12px と左右の余白で数える。
     余白 16px の内訳: 棒の外なら、棒との間 6px と題名の下地の左右 4px ずつ。棒の中なら、棒の枠 1px と内側 4px と題名の下地 2px を左右に（mock.css の .tl-label）。 */
  var TL_NARROW_TRACK = 560;
  var TL_CHAR = 12;
  var TL_LABEL_PAD = 16;
  var WEEKDAY = ['月', '火', '水', '木', '金', '土', '日'];

  function dayIndex(md) {
    var p = md.split('/');
    var month = Number(p[0]);
    var day = Number(p[1]);
    return month === 12 ? day - 7 : 24 + day;
  }

  function dateAt(index) {
    var day = 7 + index;
    return day > 31 ? { m: 1, d: day - 31 } : { m: 12, d: day };
  }

  function scaleHtml(name) {
    var scale = TL_SCALES[name];
    var cols = [];
    for (var i = 0; i < scale.cols; i += 1) {
      var at = dateAt(name === 'day' ? i : i * 7);
      var isToday = name === 'day' ? i === TL_TODAY : i === 0;
      cols.push('<span class="tl-col' + (isToday ? ' is-today' : '') + '">' +
        (name === 'day'
          ? '<span class="tnum">' + at.d + '</span><span class="tl-wd">' + WEEKDAY[i % 7] + '</span>'
          : '<span class="tnum">' + at.m + '/' + at.d + '</span><span class="tl-wd">の週</span>') + '</span>');
    }
    return cols.join('');
  }

  function labelDays(t, name) {
    var days = TL_SCALES[name].days;
    return Math.ceil((t.title.length * TL_CHAR + TL_LABEL_PAD) / (TL_NARROW_TRACK / days));
  }

  /* 題名を切らない置き方: 棒の中に収まるなら中、収まらなければ棒の右、右に場所がなければ棒の左。
     題名が占める日数も段分けに数えるので、隣のタスクと重ならない。 */
  function placeItem(t, name) {
    var days = TL_SCALES[name].days;
    var end = dayIndex(t.due);
    var point = !t.start;
    var from = point ? end : Math.max(0, dayIndex(t.start));
    var to = Math.min(days, end + 1);
    var need = labelDays(t, name);
    var side = 'inside';
    if (point || to - from < need) {
      if (to + need <= days) side = 'right';
      else if (from - need >= 0) side = 'left';
      else if (point) side = days - to >= from ? 'right' : 'left';
    }
    return {
      t: t, point: point, end: end, from: from, to: to, side: side,
      occFrom: side === 'left' ? Math.max(0, from - need) : from,
      occTo: side === 'right' ? Math.min(days, to + need) : to
    };
  }

  /* 1行ぶんの棒と点。重なる期間は段を分ける。 */
  function trackHtml(list, name) {
    var days = TL_SCALES[name].days;
    var items = list.filter(function (t) { return t.due; }).map(function (t) {
      return placeItem(t, name);
    }).filter(function (it) { return it.end >= 0 && it.from < days; });
    items.sort(function (x, y) { return x.occFrom - y.occFrom; });
    var lanes = [];
    items.forEach(function (it) {
      var lane = 0;
      while (lane < lanes.length && lanes[lane] > it.occFrom) lane += 1;
      lanes[lane] = it.occTo;
      it.lane = lane;
    });
    var html = items.map(function (it) {
      var t = it.t;
      var span = it.occTo - it.occFrom;
      var cls = 'tl-item tl-' + t.type + ' tl-side-' + it.side + (t.state === 'done' ? ' is-done' : '');
      var style = 'left:' + (it.occFrom / days * 100) + '%;width:' + (span / days * 100) + '%;top:' + (6 + it.lane * 32) + 'px';
      var label = '<span class="tl-label"><span class="tl-label-text">' + esc(t.title) + '</span></span>';
      var basis = 'flex-basis:' + ((it.to - it.from) / span * 100) + '%';
      var mark = it.point
        ? '<span class="tl-mark tl-mark-point" style="' + basis + '"><span class="tl-diamond" aria-hidden="true"></span></span>'
        : '<span class="tl-mark tl-mark-bar" style="' + basis + '">' + (it.side === 'inside' ? label : '') + '</span>';
      var inner = it.side === 'inside' ? mark : it.side === 'right' ? mark + label : label + mark;
      var title = esc(t.title) + '（' + TYPES[t.type].name + '、' + (t.start ? t.start + '〜' : '開始日なし、期限 ') + t.due + '、' + STATE_WORD[t.state] + '）';
      return '<button class="' + cls + '" type="button" style="' + style + '" title="' + title + '"' + taskAttrs(t) + '>' + inner + '</button>';
    }).join('');
    var height = Math.max(1, lanes.length) * 32 + 12;
    return '<div class="tl-track" style="height:' + height + 'px">' + html + '</div>';
  }

  function timelineRows(scope) {
    var rows = [];
    if (scope === 'team') {
      var teamTasks = team.tasks.filter(function (t) { return t.scope === 'team'; });
      members().forEach(function (m) {
        rows.push({ who: m, list: teamTasks.filter(function (t) { return t.who.indexOf(m.id) !== -1; }) });
      });
      rows.push({ who: null, list: teamTasks.filter(function (t) { return !t.who.length; }) });
      return rows;
    }
    var personal = team.tasks.filter(function (t) { return t.scope === 'personal'; });
    var ordered = members().sort(function (x, y) { return (y.you ? 1 : 0) - (x.you ? 1 : 0); });
    ordered.forEach(function (m) {
      var list = personal.filter(function (t) { return t.who.indexOf(m.id) !== -1; });
      if (m.you || list.length) rows.push({ who: m, list: list });
    });
    return rows;
  }

  function timelineHtml(scope, name) {
    var scale = TL_SCALES[name];
    var today = (TL_TODAY + 0.5) / scale.days * 100;
    var rows = timelineRows(scope).map(function (r) {
      var who = r.who
        ? avatarHtml(r.who, 'sm') + '<span class="tl-name">' + esc(r.who.label) + '</span>'
        : '<span class="avatar avatar-sm avatar-none" aria-hidden="true"></span><span class="tl-name t2">担当なし</span>';
      return '<div class="tl-row"><div class="tl-who">' + who + '</div>' + trackHtml(r.list, name) + '</div>';
    }).join('');
    return '<div class="tl" style="--tl-cols:' + scale.cols + '" data-when="scope:' + scope + ';tlscale:' + name + '">' +
      '<div class="tl-row tl-head"><div class="tl-who note-3">' + (scope === 'team' ? '担当' : '個人タスク') + '</div><div class="tl-scale">' + scaleHtml(name) + '</div></div>' +
      '<div class="tl-rows">' + rows +
      '<div class="tl-overlay" aria-hidden="true"><span class="tl-today" style="left:' + today + '%"></span></div>' +
      '</div></div>';
  }

  function renderTimeline(el) {
    el.innerHTML = ['team', 'personal'].map(function (scope) {
      return timelineHtml(scope, 'day') + timelineHtml(scope, 'week');
    }).join('');
  }

  /* いまの区分（チーム／個人）と絞り込みに従う。どちらかが変わるたびに applyTaskFilter から描き直す。 */
  function renderTimelineUndated(el) {
    var scope = getState('scope');
    var list = team.tasks.filter(function (t) {
      return t.scope === scope && !t.due && (scope === 'team' || t.who.indexOf(YOU) !== -1) &&
        passesFilter(t.type, t.state, t.who.length ? t.who : ['none']);
    });
    el.innerHTML = list.length
      ? '期限のないタスクは、タイムラインに出ません（' + list.length + ' 件: ' + list.map(function (t) { return esc(t.title); }).join('、') + '）。ボードで見られます。'
      : '期限のないタスクはありません（いまの絞り込み）。';
  }

  /* ---------- メンバー（members.html） ---------- */

  function renderInviteMembers(el) {
    var owner = byId(YOU).role === 'owner';
    var list = members();
    el.innerHTML =
      '<div class="card-head"><h2 class="card-title">メンバー</h2><span class="note tnum">' + list.length + ' 人</span></div>' +
      '<div class="rows">' + list.map(function (m) {
        var menu = owner && !m.you
          ? '<details class="menu"><summary aria-label="' + esc(m.name) + ' の操作">…</summary>' +
            '<div class="menu-pop"><button class="btn btn-caution btn-sm" type="button" data-open="modal-remove">取り外す</button></div></details>'
          : '';
        return '<div class="row">' + avatarHtml(m) +
          '<div class="row-grow"><span class="strong">' + esc(m.label) + '</span></div>' +
          '<div class="row-end"><span class="chip ' + (m.role === 'owner' ? 'chip-action' : 'chip-neutral') + '">' + (m.role === 'owner' ? '作成者' : 'メンバー') + '</span>' + menu + '</div></div>';
      }).join('') + '</div>';
  }

  /* ---------- 設定（settings.html） ---------- */

  function renderOtherTeams(el) {
    var others = myTeams.filter(function (t) { return t.id !== team.id; });
    if (!others.length) {
      el.innerHTML = '<p class="empty">ほかに所属しているチームはありません。</p>';
      return;
    }
    var allHidden = getState('hideall') === 'on';
    el.innerHTML = others.map(function (t) {
      var mine = t.members.filter(function (m) { return m.id === YOU; })[0];
      var scope = allHidden ? 'hidden' : mine.scope;
      return '<div class="row"><span class="team-mark" aria-hidden="true">' + esc(t.mark) + '</span>' +
        '<span class="row-grow"><span class="strong">' + esc(t.name) + '</span><span class="chip chip-neutral">' + SCOPE_WORD[scope] + '</span></span>' +
        '<span class="row-end"><a class="btn-text" href="' + teamHref('settings.html#share', t.id) + '" data-team-pick="' + t.id + '">このチームを開く</a></span></div>';
    }).join('');
  }

  function renderShareLog(el) {
    var mine = byId(YOU);
    var lines = [];
    var started = { overall: '総合の段階だけの共有を始めました', axes: '軸の段階までの共有を始めました' };
    if (getState('hideall') === 'on') lines.push(['いま', 'すべてのチームで非公開にしました']);
    if (mine.scope !== 'hidden') lines.push(['12/9 8:00', started[mine.scope]]);
    lines.push(['12/8 21:30', 'チームに参加しました（非公開）']);
    el.innerHTML = lines.map(function (l) {
      return '<li><time class="note tnum">' + l[0] + '</time><span>' + l[1] + '</span></li>';
    }).join('');
  }

  function renderAccount(el) {
    el.textContent = 'member-' + YOU + '@example.invalid';
  }

  /* 共有設定の「ほかのメンバーからの見え方」。いまの利用者の今日から、選んだ範囲ごとの見え方を作る。 */
  function renderSharePreview(el) {
    var me = PEOPLE[YOU];
    var data = me.today;
    var shown = data
      ? '<span data-when="share:overall axes">' + levelHtml(data.level) + '</span>' +
        '<span class="inline" data-when="share:axes">' + AXES.map(function (axis) {
          return '<span class="chip chip-neutral"><span class="axis-name">' + axis.short + '</span>' + axis.words[band(axis, data[axis.key])] + '</span>';
        }).join('') + '</span>'
      : '<span data-when="share:overall axes">' + waitingHtml(null, '最新のデータを待っています') + '</span>';
    el.innerHTML =
      '<span class="avatar" aria-hidden="true">' + YOU.toUpperCase() + '</span>' +
      '<span class="row-name">' + esc(me.name) + '</span>' +
      '<span class="row-grow"><span data-when="share:hidden">' + privateHtml() + '</span>' + shown + '</span>' +
      '<span class="row-end">' + (data ? '<time class="note-3" data-when="share:overall axes">' + data.at + '</time>' : '') +
      '<span class="note-3" data-when="share:hidden">—</span></span>';
  }

  function renderSelfAssignee(el) {
    el.innerHTML = '<input type="checkbox" checked disabled>' + avatarHtml(byId(YOU)) +
      '<span class="row-name">' + esc(whoName(YOU)) + '</span>';
  }

  var PANE_BY_HASH = { '#share': 'share', '#ai-consent': 'ai', '#account': 'account' };

  function applyHashPane() {
    if (!body.hasAttribute('data-hash-pane')) return;
    var pane = PANE_BY_HASH[window.location.hash];
    if (pane) body.setAttribute('data-variant-pane', pane);
  }

  /* ---------- 会議と無理ぽAI（meetings.html） ---------- */

  var muripo = { target: null, opener: null, allowWrite: false, text: '', meeting: null, channel: '' };
  var typingTimer = null;
  var attending = {};

  function todaysMeetings() {
    return (team.meetings || []).slice().sort(function (x, y) { return minutes(x.start) - minutes(y.start); });
  }

  function findMeeting(id) {
    return todaysMeetings().filter(function (m) { return m.id === id; })[0] || null;
  }

  function attendLabel(going) {
    return going ? '参加予定にしました' : '参加予定';
  }

  function meetingCard(m) {
    var people = m.who.map(byId).filter(Boolean);
    var going = attending[m.id] === true;
    var link = m.link
      ? '<span class="chip chip-blue">' + icon('video') + '会議リンクあり</span>'
      : '<span class="chip chip-muted">会議リンクなし</span>';
    return '<article class="card meeting" data-meeting-card="' + m.id + '" aria-labelledby="meeting-' + m.id + '">' +
      '<div class="spread"><span class="meeting-time tnum"><time>' + m.start + '</time>–<time>' + m.end + '</time></span>' + link + '</div>' +
      '<h3 class="meeting-title" id="meeting-' + m.id + '">' + esc(m.title) + '</h3>' +
      '<div class="meeting-who"><span class="avatars">' + people.map(function (p) { return avatarHtml(p, 'sm'); }).join('') + '</span>' +
      '<span class="note">' + esc(people.map(function (p) { return p.label; }).join('、')) + '</span></div>' +
      '<p class="note meeting-going" data-going-note' + (going ? '' : ' hidden') + '>' + icon('check') + 'あなたは参加予定です</p>' +
      '<div class="meeting-actions">' +
      '<button class="btn btn-secondary btn-sm btn-attend" type="button" data-attend="' + m.id + '" aria-pressed="' + going + '">' + icon('check') + '<span data-attend-label>' + attendLabel(going) + '</span></button>' +
      '<button class="btn btn-sm btn-muripo" type="button" data-muripo-meeting="' + m.id + '">' + icon('muripo') + '無理ぽ</button>' +
      '</div></article>';
  }

  function renderMeetings(el) {
    var list = todaysMeetings();
    el.innerHTML = list.length ? list.map(meetingCard).join('') : '<p class="empty">今日の会議はありません</p>';
  }

  function renderMeetingCount(el) {
    el.textContent = todaysMeetings().length + '件';
  }

  /* 「参加予定」はその場の表示だけを変える（モックなので保存しない）。 */
  function toggleAttend(button) {
    var id = button.getAttribute('data-attend');
    attending[id] = !attending[id];
    var card = button.closest('[data-meeting-card]');
    button.setAttribute('aria-pressed', String(attending[id]));
    button.querySelector('[data-attend-label]').textContent = attendLabel(attending[id]);
    card.querySelector('[data-going-note]').hidden = !attending[id];
  }

  function meetingField(key) {
    var m = muripo.meeting;
    if (!m) return '';
    if (key === 'time') return m.start + '–' + m.end;
    if (key === 'count') return m.who.length + '人';
    return m.title;
  }

  /* 会議のカードの「無理ぽ」から入る。その会議を選んだ状態（予定の名前の欄と、相手の「会議」）で送り先の段階へ。 */
  function chooseMeeting(id) {
    muripo.meeting = id ? findMeeting(id) : null;
    var input = document.getElementById('m-meeting');
    if (input) input.value = muripo.meeting ? muripo.meeting.title : '';
    each('[data-muripo-meeting-field]', function (el) {
      el.textContent = meetingField(el.getAttribute('data-muripo-meeting-field'));
    });
    each('[data-render="muripo-people"]', renderMuripoPeople);
    var chosen = muripo.meeting ? 'meeting' : 'none';
    applySet('chosen:' + chosen + ';whom:' + (muripo.meeting ? 'meeting' : 'person') + ';slacknote:off;step:to');
  }

  /* 相手の「人」: 会議を選んでいればその会議の参加者、選んでいなければチームのメンバー（あなたを除く）。 */
  function renderMuripoPeople(el) {
    var ids = muripo.meeting ? muripo.meeting.who : team.members.map(function (m) { return m.id; });
    var others = ids.map(byId).filter(function (m) { return m && !m.you; });
    el.innerHTML = others.map(function (m) {
      return '<button class="pick-row" type="button" data-muripo-start="' + m.id + '">' + avatarHtml(m) +
        '<span class="row-grow strong">' + esc(m.name) + '</span><span class="chev" aria-hidden="true"></span></button>';
    }).join('');
  }

  function fieldValue(id, fallback) {
    var el = document.getElementById(id);
    var value = el ? el.value.trim() : '';
    return value || fallback;
  }

  var REASON_CLAUSE = {
    busy: '都合がつかなくなり',
    packed: '予定が立て込んでしまい',
    low: '今日は余裕が少なく'
  };

  /* 会議名・宛名・候補の日時は、ここ（ブラウザ）で差し込む。AI には種類・宛先の種類・調子・理由の種類・候補の日時の有無だけを渡す前提。
     ひな形は理由の種類を使わず、種類と調子だけで決まる。 */
  function draftText(draft) {
    var name = muripo.target === 'meeting' ? 'みなさん' : PEOPLE[muripo.target].name + ' さん';
    var plan = '『' + fieldValue('m-meeting', '今日の予定') + '』';
    var when = fieldValue('m-when', '別の日時');
    var kind = getState('kind');
    var brief = getState('tone') === 'brief';
    var why = REASON_CLAUSE[getState('reason')];
    var ai = brief ? {
      decline: name + '、' + why + '、' + plan + 'は欠席します。決まったことの共有をお願いします。',
      reschedule: name + '、' + why + '、' + plan + 'の日程を変えられますか。' + when + ' なら参加できます。',
      async: name + '、' + why + '、' + plan + 'は非同期で参加します。あとでコメントします。'
    } : {
      decline: name + '、' + plan + 'ですが、' + why + '、今回は参加を見送らせてください。決まったことは、あとで共有していただけると助かります。',
      reschedule: name + '、' + plan + 'ですが、' + why + '、日程を変更していただけますか。' + when + ' でしたら参加できます。ご都合を教えていただけると助かります。',
      async: name + '、' + plan + 'ですが、' + why + '、今回は非同期で参加させてください。資料とメモを読んで、あとでコメントを送ります。'
    };
    var template = brief ? {
      decline: name + '、' + plan + 'は欠席します。',
      reschedule: name + '、' + plan + 'の日程を変更させてください。候補は ' + when + ' です。',
      async: name + '、' + plan + 'は非同期で参加します。'
    } : {
      decline: name + '、' + plan + 'は都合がつかず、欠席させてください。よろしくお願いします。',
      reschedule: name + '、' + plan + 'の日程を変更させてください。候補は ' + when + ' です。ご都合を教えてください。',
      async: name + '、' + plan + 'は非同期で参加させてください。あとでメモを確かめます。'
    };
    return (draft === 'ai' ? ai : template)[kind];
  }

  /* 人あての Slack の DM は、要件 Q11 のどちらの案でもフェーズ1では送れない（ア は送れず、イ は Slack の本人の結びつけを入れるまで）。
     送れるのは、Slack の会議あて（チームの投稿先チャンネル）だけ。 */
  function canSend() {
    return getState('via') === 'slack' && muripo.target === 'meeting';
  }

  function destinationText() {
    if (getState('via') === 'copy') return 'コピーして、あなたが送ります';
    if (!canSend()) return 'Slack の DM では送れないため、コピーして、あなたが送ります';
    return 'Slack の ' + muripo.channel + ' へ';
  }

  function updateDestination() {
    each('[data-muripo-dest]', function (el) { el.textContent = destinationText(); });
    each('[data-muripo-send-label]', function (el) { el.textContent = muripo.channel + ' に送る'; });
  }

  /* 「送る」は、画面が見ていた送り先に結びつける（要件 AC-2-46）。見本「送るまでに投稿先が変わった」では、
     1回目は送らずに新しい送り先を見せ、本人がもう一度押したときだけ送る。 */
  var MOVED_CHANNEL = '#mock-moved-channel';
  function pressSend() {
    if (getState('destsample') === 'moved' && muripo.channel !== MOVED_CHANNEL) {
      muripo.channel = MOVED_CHANNEL;
      updateDestination();
      setState('destmoved', 'on');
      var status = document.getElementById('muripo-status');
      if (status) status.textContent = '送り先が変わりました。まだ送っていません。新しい送り先を確かめて、もう一度押してください。';
      return;
    }
    applySet('sent:send;step:done');
  }

  function stopTyping() {
    window.clearInterval(typingTimer);
    typingTimer = null;
  }

  function finishTyping(area) {
    stopTyping();
    area.value = muripo.text;
    area.readOnly = false;
    area.removeAttribute('aria-busy');
    setState('typing', 'off');
    var status = document.getElementById('muripo-status');
    if (status) status.textContent = '文面ができました。確かめて、必要なら直してください。';
  }

  /* 打っているように文字が出る演出。1回だけで、ループしない。動きを減らす設定では、演出なしで全文を出す。 */
  function typeDraft() {
    var area = document.getElementById('draft-text');
    stopTyping();
    var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduce) {
      finishTyping(area);
      return;
    }
    area.readOnly = true;
    area.value = '';
    area.setAttribute('aria-busy', 'true');
    setState('typing', 'on');
    var at = 0;
    typingTimer = window.setInterval(function () {
      at += 2;
      area.value = muripo.text.slice(0, at);
      if (at >= muripo.text.length) finishTyping(area);
    }, 40);
  }

  function begin(draft) {
    setState('draft', draft);
    muripo.text = getState('draft') === 'self' ? '' : draftText(getState('draft'));
    muripo.channel = team.slack.channel;
    updateDestination();
    setState('destmoved', 'off');
    setState('target', muripo.target === 'meeting' ? 'meeting' : 'person');
    setState('cansend', canSend() ? 'yes' : 'no');
    muripo.allowWrite = true;
    setState('step', 'write');
    muripo.allowWrite = false;
    if (getState('draft') === 'self') {
      var area = document.getElementById('draft-text');
      finishTyping(area);
      document.getElementById('muripo-status').textContent = '自動では作りませんでした。欄に書いて送れます。';
      return;
    }
    typeDraft();
  }

  /* 判定は、機能フラグ（Sarashina）が切れていても毎回行う（要件 Q18、決定 2026-12-10）。見本の値を判定の結果にする。 */
  function judgeBeforeWriting() {
    setState('verdict', getState('judgesample'));
    return getState('verdict');
  }

  /* 文面づくりの入口はここだけ。判定 → フラグ → 同意の順に、毎回確かめる（要件 §3.2.6 の 4）。
     判定は Sarashina の同意を見ないので、初めて使う人もその場の同意にたどり着く。
     その場で同意したら、ここへ入り直す（判定もやり直す）。 */
  function startWriting(target, opener, forceTemplate) {
    muripo.target = target;
    muripo.opener = opener;
    if (judgeBeforeWriting() !== 'allow') {
      begin('self');
      return;
    }
    if (forceTemplate || getState('ai') !== 'on') {
      begin('template');
      return;
    }
    if (getState('consent') !== 'yes') {
      openModal('modal-consent', opener);
      return;
    }
    begin(getState('result') === 'fail' ? 'fallback' : 'ai');
  }

  /* 状態を直接書き換えても、同意と判定の許可なしに AI の下書きや文面の画面にはならない。 */
  function guardState(group, value) {
    var writingAllowed = getState('verdict') === 'allow';
    if (group === 'draft' && value !== 'self' && !writingAllowed) return 'self';
    if (group === 'draft' && value === 'ai' && !(getState('ai') === 'on' && getState('consent') === 'yes' && getState('verdict') === 'allow')) return 'template';
    if (group === 'step' && value === 'write' && !muripo.allowWrite) return 'who';
    if (group === 'cansend' && value === 'yes' && !canSend()) return 'no';
    return value;
  }

  /* ---------- 左上のチームの切り替え ---------- */

  function renderTeamMenu(el) {
    var here = currentPage();
    var target = here === 'member.html' ? 'dashboard.html' : here;
    el.innerHTML =
      '<p class="team-menu-label" role="presentation">所属しているチーム</p>' +
      myTeams.map(function (t) {
        return '<a class="team-item" role="menuitemradio" tabindex="-1" aria-checked="' + (t.id === team.id) + '" href="' + teamHref(target, t.id) + '" data-team-pick="' + t.id + '">' +
          '<span class="team-mark" aria-hidden="true">' + esc(t.mark) + '</span>' +
          '<span class="team-item-text"><span class="team-item-name">' + esc(t.name) + '</span><span class="team-meta tnum">' + t.members.length + '人</span></span>' +
          '<span class="team-check" aria-hidden="true"></span></a>';
      }).join('') +
      '<hr class="divider team-divider" role="separator">' +
      '<a class="team-action" role="menuitem" tabindex="-1" href="groups-new.html">' + icon('plus') + 'チームを作成</a>' +
      '<a class="team-action" role="menuitem" tabindex="-1" href="join.html">' + icon('link') + '招待リンクで参加</a>';
  }

  var RENDERERS = {
    summary: renderSummary,
    breakdown: renderBreakdown,
    members: renderMembers,
    joined: renderJoined,
    updated: renderUpdated,
    'member-head': renderMemberHead,
    'member-picks': renderMemberPicks,
    'member-detail': renderMemberDetail,
    'member-tasks': renderMemberTasks,
    'others-personal': renderOthersPersonal,
    'who-options': renderWhoOptions,
    assignees: renderAssignees,
    timeline: renderTimeline,
    'timeline-undated': renderTimelineUndated,
    'invite-members': renderInviteMembers,
    'other-teams': renderOtherTeams,
    'share-log': renderShareLog,
    account: renderAccount,
    'share-preview': renderSharePreview,
    'self-assignee': renderSelfAssignee,
    'muripo-people': renderMuripoPeople,
    meetings: renderMeetings,
    'meeting-count': renderMeetingCount
  };

  function fillTeamFields() {
    var values = {
      name: team.name,
      mark: team.mark,
      count: team.members.length + '人',
      channel: team.slack.channel,
      workspace: team.slack.workspace,
      invite: 'https://butchingu.example.invalid/join#' + team.token,
      you: PEOPLE[YOU].name
    };
    each('[data-team-field]', function (el) {
      var value = values[el.getAttribute('data-team-field')];
      if ('value' in el && el.tagName === 'INPUT') el.value = value;
      else el.textContent = value;
    });
  }

  /* 招待リンクの全体は、発行した直後の見本（?invite=fresh。チームを作った直後に付く）だけで見せる。
     見せたら URL から外すので、ページを開き直しても全体は出ない。 */
  function applyInviteSample() {
    if (!body.hasAttribute('data-variant-invite') || params.get('invite') !== 'fresh') return;
    body.setAttribute('data-variant-invite', 'fresh');
    params.delete('invite');
    var query = params.toString();
    window.history.replaceState(null, '', currentPage() + (query ? '?' + query : '') + window.location.hash);
  }

  function applyTeam() {
    body.setAttribute('data-variant-role', byId(YOU).role);
    if (body.hasAttribute('data-variant-ai') && params.get('ai') === 'on') body.setAttribute('data-variant-ai', 'on');
    if (body.hasAttribute('data-variant-aiconsent') && /^(yes|no)$/.test(params.get('aiconsent') || '')) body.setAttribute('data-variant-aiconsent', params.get('aiconsent'));
    applyInviteSample();
    if (body.hasAttribute('data-variant-slack')) body.setAttribute('data-variant-slack', slackNow);
    if (body.hasAttribute('data-team-share')) body.setAttribute('data-variant-share', byId(YOU).scope);
    if (body.hasAttribute('data-variant-view')) {
      var stored = readStored(VIEW_KEY);
      if (stored === 'level' || stored === 'score') body.setAttribute('data-variant-view', stored);
    }
    applyHashPane();
    fillTeamFields();
    each('[data-nav]', renderNav);
    each('[data-me]', renderMe);
    each('[data-render]', function (el) {
      RENDERERS[el.getAttribute('data-render')](el);
    });
    each('[data-col]', renderTaskColumn);
    each('[data-state-count]', renderStateCount);
    each('[data-team-menu]', renderTeamMenu);
    each('[data-icon]', function (el) {
      el.insertAdjacentHTML('afterbegin', icon(el.getAttribute('data-icon')));
    });
    linkTabs();
    relink();
  }

  /* タブと、そのタブのパネル（data-tabpanel を付け、data-when がタブの data-set と同じもの）を id で結ぶ。 */
  function linkTabs() {
    each('[role="tab"][data-set]', function (tab) {
      var spec = tab.getAttribute('data-set').split(';')[0];
      var key = spec.replace(':', '-');
      if (!tab.id) tab.id = 'tab-' + key;
      var panels = Array.prototype.filter.call(document.querySelectorAll('[data-tabpanel][data-when]'), function (el) {
        return el.getAttribute('data-when') === spec;
      });
      var ids = panels.map(function (panel, at) {
        if (!panel.id) panel.id = 'panel-' + key + (at ? '-' + at : '');
        panel.setAttribute('role', 'tabpanel');
        panel.setAttribute('aria-labelledby', tab.id);
        return panel.id;
      });
      if (ids.length) tab.setAttribute('aria-controls', ids.join(' '));
    });
  }

  /* タブの列の中では、左右の矢印・Home・End で隣のタブへ移り、そのタブを選ぶ。 */
  function onTabKey(event) {
    var tab = event.target.closest && event.target.closest('[role="tab"]');
    var list = tab && tab.closest('[role="tablist"]');
    if (!list || ['ArrowLeft', 'ArrowRight', 'Home', 'End'].indexOf(event.key) === -1) return false;
    event.preventDefault();
    var tabs = Array.prototype.slice.call(list.querySelectorAll('[role="tab"]'));
    var at = tabs.indexOf(tab);
    var next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length;
    tabs[next].focus();
    tabs[next].click();
    return true;
  }

  function teamParts() {
    var root = document.querySelector('[data-team-switch]');
    if (!root) return null;
    return { root: root, button: root.querySelector('[data-team-button]'), menu: root.querySelector('[data-team-menu]') };
  }

  function menuItems(menu) {
    return Array.prototype.slice.call(menu.querySelectorAll('[role^="menuitem"]'));
  }

  function openTeamMenu(focusItem) {
    var parts = teamParts();
    var anchor = parts.button.getBoundingClientRect();
    parts.menu.style.top = (anchor.bottom + 4) + 'px';
    parts.menu.style.left = anchor.left + 'px';
    parts.menu.hidden = false;
    parts.button.setAttribute('aria-expanded', 'true');
    if (!focusItem) return;
    var checked = parts.menu.querySelector('[aria-checked="true"]');
    (checked || menuItems(parts.menu)[0]).focus();
  }

  function closeTeamMenu(returnFocus) {
    var parts = teamParts();
    if (!parts || parts.menu.hidden) return;
    parts.menu.hidden = true;
    parts.button.setAttribute('aria-expanded', 'false');
    if (returnFocus) parts.button.focus();
  }

  function moveInMenu(menu, step, edge) {
    var items = menuItems(menu);
    var at = items.indexOf(document.activeElement);
    var next = edge === 'first' ? 0 : edge === 'last' ? items.length - 1 : (at + step + items.length) % items.length;
    items[next].focus();
  }

  function onTeamKey(event) {
    var parts = teamParts();
    if (!parts) return false;
    if (event.target === parts.button && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
      event.preventDefault();
      openTeamMenu(true);
      return true;
    }
    if (parts.menu.hidden) return false;
    if (event.key === 'Escape') {
      event.preventDefault();
      closeTeamMenu(true);
      return true;
    }
    if (!parts.menu.contains(event.target)) return false;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      moveInMenu(parts.menu, event.key === 'ArrowDown' ? 1 : -1);
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      moveInMenu(parts.menu, 0, event.key === 'Home' ? 'first' : 'last');
    } else if (event.key === 'Tab') {
      closeTeamMenu(false);
    } else if (event.key === ' ') {
      event.preventDefault();
      event.target.click();
    }
    return true;
  }

  /* 小さなメニューと、上端の帯の「モックの切り替え」（どちらも details）。外を押す・Esc で閉じる。 */
  var DETAILS_MENU = 'details.menu, details.mock-switch';

  function closeDetailsMenus(except, returnFocus) {
    each(DETAILS_MENU, function (menu) {
      if (!menu.open || menu === except) return;
      menu.open = false;
      if (returnFocus) menu.querySelector('summary').focus();
    });
  }

  /* ---------- 状態の切り替え ---------- */

  function getState(group) {
    return body.getAttribute('data-variant-' + group);
  }

  function parseCondition(text) {
    var at = text.indexOf(':');
    return { group: text.slice(0, at).trim(), values: text.slice(at + 1).trim().split(/\s+/) };
  }

  function matches(spec) {
    return spec.split(';').every(function (part) {
      var c = parseCondition(part);
      return c.values.indexOf(getState(c.group)) !== -1;
    });
  }

  function each(selector, fn) {
    Array.prototype.forEach.call(document.querySelectorAll(selector), fn);
  }

  function setEnabled(el, enabled) {
    if (el.tagName === 'BUTTON') {
      el.disabled = !enabled;
    } else if (enabled) {
      el.removeAttribute('aria-disabled');
      el.removeAttribute('tabindex');
    } else {
      el.setAttribute('aria-disabled', 'true');
      el.setAttribute('tabindex', '-1');
    }
  }

  function updateRequirements() {
    each('[data-requires], [data-requires-input], [data-requires-change], [data-requires-order]', function (el) {
      var ok = true;
      var need = el.getAttribute('data-requires');
      if (need) {
        var when = el.getAttribute('data-requires-when');
        var gate = when ? document.getElementById(when) : null;
        if (!gate || gate.checked) ok = ok && document.getElementById(need).checked;
      }
      var input = el.getAttribute('data-requires-input');
      if (input) ok = ok && document.getElementById(input).value.trim() !== '';
      var change = el.getAttribute('data-requires-change');
      if (change) ok = ok && getState(change) !== baseline[change];
      var order = el.getAttribute('data-requires-order');
      if (order) ok = ok && datesInOrder(order);
      setEnabled(el, ok);
    });
    each('[data-order-warning]', function (el) {
      el.hidden = datesInOrder(el.getAttribute('data-order-warning'));
    });
  }

  /* 「開始日 期限」の2つの日付の欄。両方が入っているときだけ、開始日 ≦ 期限 を求める（要件 AC-3-01）。 */
  function datesInOrder(ids) {
    var pair = ids.split(' ').map(function (id) { return document.getElementById(id).value; });
    return !pair[0] || !pair[1] || pair[0] <= pair[1];
  }

  function render() {
    each('[data-when]', function (el) {
      el.hidden = !matches(el.getAttribute('data-when'));
    });
    each('[data-set]', function (el) {
      if (el.tagName === 'INPUT') return;
      var on = matches(el.getAttribute('data-set').split(';')[0]);
      if (el.getAttribute('role') === 'tab') {
        el.setAttribute('aria-selected', String(on));
        el.tabIndex = on ? 0 : -1;
      } else if (el.classList.contains('pick')) {
        el.setAttribute('aria-pressed', String(on));
      }
    });
    each('.step[data-mark]', function (el) {
      if (matches(el.getAttribute('data-mark'))) el.setAttribute('aria-current', 'step');
      else el.removeAttribute('aria-current');
    });
    each('[data-mark]', function (el) {
      el.classList.toggle('is-on', matches(el.getAttribute('data-mark')));
    });
    each('[data-disabled-when]', function (el) {
      var off = matches(el.getAttribute('data-disabled-when'));
      el.classList.toggle('is-disabled', off);
      el.inert = off;
    });
    each('input[data-state]', function (el) {
      var value = getState(el.getAttribute('data-state'));
      el.checked = el.type === 'checkbox' ? value === 'on' : value === el.value;
    });
    var moved = false;
    each('input[type="radio"][data-state]:checked', function (el) {
      var option = el.closest('label');
      if (moved || !option || !option.hidden) return;
      var fallback = document.querySelector('input[data-state="' + el.getAttribute('data-state') + '"][data-fallback]');
      if (fallback) {
        body.setAttribute('data-variant-' + fallback.getAttribute('data-state'), fallback.value);
        moved = true;
      }
    });
    if (moved) {
      render();
      return;
    }
    each('[data-joined-link]', function (a) {
      a.setAttribute('href', 'dashboard.html?team=seminar&as=b&joined=' + getState('share'));
    });
    applyTaskFilter();
    updateRequirements();
  }

  function onStateChange(group, value) {
    if (group === 'view') writeStored(VIEW_KEY, value);
    if (group === 'pane' && body.hasAttribute('data-hash-pane')) {
      var hash = Object.keys(PANE_BY_HASH).filter(function (key) { return PANE_BY_HASH[key] === value; })[0];
      window.history.replaceState(null, '', hash);
    }
    if (group === 'slack') {
      rememberSlack(value);
      relink();
    }
    if (group === 'ai' || group === 'consent' || group === 'aiconsent') relink();
    if (group === 'hideall') {
      each('[data-render="other-teams"]', renderOtherTeams);
      each('[data-render="share-log"]', renderShareLog);
      relink();
    }
    if (group === 'step' && value !== 'write') stopTyping();
  }

  /* 段階が変わったら、段階の表示（data-step-anchor）を画面の上端に合わせ、その段階の見出しにフォーカスを移す。
     ページの先頭に戻すと、新しい段階が画面の外に出て、進んだことが見えなかった。 */
  function revealStep(value) {
    var anchor = value === 'list' ? null : document.querySelector('[data-step-anchor]');
    if (anchor) anchor.scrollIntoView({ block: 'start' });
    else window.scrollTo(0, 0);
    var head = document.querySelector('[data-when="step:' + value + '"] [data-step-head]');
    if (head) head.focus({ preventScroll: true });
  }

  function setState(group, value) {
    var next = guardState(group, value);
    body.setAttribute('data-variant-' + group, next);
    onStateChange(group, next);
    render();
    if (group === 'step') revealStep(next);
  }

  function applySet(spec) {
    spec.split(';').forEach(function (part) {
      var c = parseCondition(part);
      setState(c.group, c.values[0]);
    });
  }

  /* アイコンを含むボタンでも、文言を戻すときに中身ごと戻す。 */
  function flash(el, text) {
    if (!el.hasAttribute('data-label')) el.setAttribute('data-label', el.innerHTML);
    el.textContent = text;
    window.clearTimeout(el._flashTimer);
    el._flashTimer = window.setTimeout(function () {
      el.innerHTML = el.getAttribute('data-label');
      var rebase = el.getAttribute('data-rebase');
      if (rebase) {
        baseline[rebase] = getState(rebase);
        updateRequirements();
      }
    }, 2000);
  }

  function copyFrom(id) {
    var source = document.getElementById(id);
    var text = 'value' in source ? source.value : source.textContent;
    if (navigator.clipboard && window.isSecureContext) {
      return navigator.clipboard.writeText(text).then(
        function () { return true; },
        function () { return copyBySelection(source); }
      );
    }
    return Promise.resolve(copyBySelection(source));
  }

  function copyBySelection(source) {
    if (typeof source.select !== 'function' || typeof document.execCommand !== 'function') return false;
    source.select();
    var copied = document.execCommand('copy');
    source.setSelectionRange(0, 0);
    return copied;
  }

  function copyAndReport(button) {
    copyFrom(button.getAttribute('data-copy')).then(function (copied) {
      if (!copied) {
        flash(button, 'コピーできませんでした');
        return;
      }
      var after = button.getAttribute('data-copied-set');
      if (after) applySet(after);
      else flash(button, 'コピーしました');
    });
  }

  function openModal(id, opener) {
    var modal = document.getElementById(id);
    if (!modal || body.classList.contains('modal-open')) return;
    var menu = opener.closest('details');
    if (menu) menu.open = false;
    closeTeamMenu(false);
    fillTaskModal(modal, opener);
    lastFocus = opener;
    modal.hidden = false;
    body.classList.add('modal-open');
    inertDuringModal = Array.prototype.filter.call(body.children, function (el) {
      return el !== modal && el.tagName !== 'SCRIPT' && !el.inert;
    });
    inertDuringModal.forEach(function (el) { el.inert = true; });
    var first = modal.querySelector('input, select, textarea, button, a[href]');
    if (first) first.focus();
  }

  function closeModals() {
    each('.modal-backdrop', function (el) { el.hidden = true; });
    body.classList.remove('modal-open');
    inertDuringModal.forEach(function (el) { el.inert = false; });
    inertDuringModal = [];
    if (lastFocus && document.contains(lastFocus)) lastFocus.focus();
    lastFocus = null;
  }

  function fillTaskModal(modal, opener) {
    if (!opener.hasAttribute('data-task-title')) return;
    each('[data-slot]', function (slot) {
      if (!modal.contains(slot)) return;
      var key = slot.getAttribute('data-slot');
      slot.textContent = opener.getAttribute('data-task-' + key) || '';
      if (key === 'type') slot.className = 'chip ' + opener.getAttribute('data-task-type-class');
    });
    body.setAttribute('data-variant-taskstate', opener.getAttribute('data-task-state'));
    body.setAttribute('data-variant-taskedit', opener.getAttribute('data-task-edit'));
    render();
  }

  function applyTaskFilter() {
    if (!document.querySelector('[data-open="modal-task"][data-type]')) return;
    each('.task[data-type], .tl-item[data-type]', function (item) {
      var show = passesFilter(item.getAttribute('data-type'), item.getAttribute('data-state'), item.getAttribute('data-who').split(' '));
      item.classList.toggle('is-filtered', !show);
    });
    each('[data-render="timeline-undated"]', renderTimelineUndated);
    each('[data-count]', function (counter) {
      var column = counter.closest('[data-column]');
      counter.textContent = column.querySelectorAll('.task:not(.is-filtered)').length;
    });
    each('[data-filter-state]', function (chip) {
      chip.setAttribute('aria-pressed', String(chip.getAttribute('data-filter-state') === taskFilter.state));
    });
  }

  function onMuripoClick(event) {
    if (event.detail > 1 && event.target.closest('[data-muripo-start], [data-muripo-meeting], [data-muripo-send], .dest')) return true;
    var attend = event.target.closest('[data-attend]');
    if (attend) {
      toggleAttend(attend);
      return true;
    }
    var fromMeeting = event.target.closest('[data-muripo-meeting]');
    if (fromMeeting) {
      chooseMeeting(fromMeeting.getAttribute('data-muripo-meeting'));
      return true;
    }
    var start = event.target.closest('[data-muripo-start]');
    if (start) {
      startWriting(start.getAttribute('data-muripo-start'), start, false);
      return true;
    }
    if (event.target.closest('[data-muripo-consent]')) {
      if (!document.getElementById('consent-ack').checked) return true;
      setState('consent', 'yes');
      closeModals();
      startWriting(muripo.target, muripo.opener, false);
      return true;
    }
    if (event.target.closest('[data-muripo-template]')) {
      closeModals();
      startWriting(muripo.target, muripo.opener, true);
      return true;
    }
    if (event.target.closest('[data-muripo-again]')) {
      startWriting(muripo.target, event.target.closest('[data-muripo-again]'), getState('draft') === 'template' && getState('ai') === 'on');
      return true;
    }
    if (event.target.closest('[data-muripo-skip]')) {
      finishTyping(document.getElementById('draft-text'));
      return true;
    }
    if (event.target.closest('[data-muripo-send]')) {
      pressSend();
      return true;
    }
    return false;
  }

  document.addEventListener('click', function (event) {
    var parts = teamParts();
    if (parts) {
      if (parts.button.contains(event.target)) {
        if (parts.menu.hidden) openTeamMenu(event.detail === 0);
        else closeTeamMenu(false);
        return;
      }
      if (!parts.menu.contains(event.target)) closeTeamMenu(false);
    }
    closeDetailsMenus(event.target.closest(DETAILS_MENU), false);
    var pick = event.target.closest('[data-team-pick]');
    if (pick) writeStored(TEAM_KEY, pick.getAttribute('data-team-pick'));

    if (event.target.closest('button[disabled], a[aria-disabled="true"]')) {
      event.preventDefault();
      return;
    }
    if (onMuripoClick(event)) return;

    var el = event.target.closest('[data-set], [data-open], [data-close], [data-copy], [data-flash], [data-focus], [data-filter-state]');
    if (!el) {
      return;
    }
    if (el.tagName === 'INPUT') return;
    if (el.hasAttribute('data-filter-state')) {
      var state = el.getAttribute('data-filter-state');
      taskFilter.state = taskFilter.state === state ? null : state;
      applyTaskFilter();
    }
    if (el.hasAttribute('data-copy')) copyAndReport(el);
    if (el.hasAttribute('data-flash')) flash(el, el.getAttribute('data-flash'));
    if (el.hasAttribute('data-close')) closeModals();
    if (el.hasAttribute('data-set')) applySet(el.getAttribute('data-set'));
    if (el.hasAttribute('data-rebase-now')) {
      var rebased = el.getAttribute('data-rebase-now');
      baseline[rebased] = getState(rebased);
      updateRequirements();
    }
    if (el.hasAttribute('data-focus')) document.getElementById(el.getAttribute('data-focus')).focus();
    if (el.hasAttribute('data-open')) openModal(el.getAttribute('data-open'), el);
  });

  /* 後ろを押して閉じるのは、押し始めも後ろだったとき。ダブルクリックの2回目（detail が 2 以上）では閉じない。
     行をダブルクリックすると、1回目で開いた同意の画面を2回目がすぐ閉じてしまい、進まないように見えたため。 */
  var pressedOnBackdrop = false;
  function isBackdrop(target) {
    return Boolean(target.classList && target.classList.contains('modal-backdrop'));
  }
  document.addEventListener('pointerdown', function (event) {
    pressedOnBackdrop = isBackdrop(event.target);
  });
  document.addEventListener('click', function (event) {
    if (isBackdrop(event.target) && pressedOnBackdrop && event.detail < 2) closeModals();
    pressedOnBackdrop = false;
  });

  document.addEventListener('keydown', function (event) {
    if (onTeamKey(event)) return;
    if (onTabKey(event)) return;
    if (event.key !== 'Escape') return;
    if (body.classList.contains('modal-open')) {
      closeModals();
      return;
    }
    closeDetailsMenus(null, true);
  });

  document.addEventListener('change', function (event) {
    var el = event.target;
    if (el.hasAttribute('data-state')) {
      var group = el.getAttribute('data-state');
      setState(group, el.type === 'checkbox' ? (el.checked ? 'on' : 'off') : el.value);
      return;
    }
    if (el.name === 'filter-type') taskFilter.type = el.value;
    if (el.name === 'filter-who') taskFilter.who = el.value;
    applyTaskFilter();
    updateRequirements();
  });

  document.addEventListener('input', updateRequirements);
  window.addEventListener('resize', function () { closeTeamMenu(false); });
  window.addEventListener('scroll', function () { closeTeamMenu(false); }, true);
  window.addEventListener('hashchange', function () {
    applyHashPane();
    render();
  });

  applyTeam();
  Array.prototype.forEach.call(body.attributes, function (attr) {
    if (attr.name.indexOf('data-variant-') === 0) baseline[attr.name.slice('data-variant-'.length)] = attr.value;
  });
  render();
})();
