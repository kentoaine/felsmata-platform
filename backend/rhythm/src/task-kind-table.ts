import type { TaskKind, TaskKindSpec } from "./task-kinds.js";

/**
 * 類型ごとの基準時間。工程の分数は「固定 + 1単位あたり × 量」。
 * 出典のある数字は調査・指針の値、それ以外は実務の目安で、本人の重みと実績で補正する前提。
 * slides は本人の目安「20枚で約3時間」に合わせ、発表練習は rehearsal に分けている。
 */
export const TASK_KIND_TABLE: readonly TaskKindSpec[] = [
  {
    kind: "slides", label: "スライド作成", unit: "枚", defaultQuantity: 20, maxQuantity: 100,
    phases: [
      { key: "outline", name: "構成を決める", todo: "伝えたいことを絞り、1枚1メッセージで話の順番を決める。", fixedMinutes: 10, minutesPerUnit: 1.5, skippable: false, load: "heavy" },
      { key: "material", name: "素材を集める", todo: "図表・データ・画像を集める。すでに揃っているなら省く。", fixedMinutes: 5, minutesPerUnit: 1, skippable: true, load: "normal" },
      { key: "build", name: "スライドを作る", todo: "決めた骨子に沿って、1枚ずつスライドに起こす。", fixedMinutes: 5, minutesPerUnit: 4.5, skippable: false, load: "normal" },
      { key: "review", name: "見直す", todo: "誤字と体裁をそろえ、話の流れを通して確かめる。", fixedMinutes: 10, minutesPerUnit: 1, skippable: false, load: "light" },
    ],
    sources: [
      { title: "SlideGenius: What are the average production rates for creating PowerPoint slides?", url: "https://www.slidegenius.com/cm-faq-question/what-are-the-average-production-rates-for-creating-powerpoint-slides" },
      { title: "ライフハッカー・ジャパン: 直前にプレゼン資料を作る方法", url: "https://www.lifehacker.jp/article/2210-how-to-make-a-last-minute-presentation-deck/" },
    ],
    hearingQuestions: [
      "スライドは全部で何枚くらいになりそうですか?",
      "話す内容はもう固まっていますか、それとも構成から考えますか?",
      "図やグラフを新しく作る枚数はどのくらいですか?",
    ],
  },
  {
    kind: "report", label: "レポート", unit: "1000字", defaultQuantity: 2, maxQuantity: 20,
    phases: [
      { key: "theme", name: "課題とテーマを確認する", todo: "設問・字数・締切・書式を確かめ、問いを1文にする。", fixedMinutes: 20, minutesPerUnit: 0, skippable: true, load: "light" },
      { key: "research", name: "資料を集めて読む", todo: "文献を探し、必要なところを読んでメモを取る。", fixedMinutes: 30, minutesPerUnit: 40, skippable: true, load: "normal" },
      { key: "outline", name: "構成を決める", todo: "序論・本論・結論の見出しと、各段落の主張を箇条書きにする。", fixedMinutes: 10, minutesPerUnit: 5, skippable: true, load: "normal" },
      { key: "draft", name: "下書きを書く", todo: "構成に沿って最後まで書き切る。", fixedMinutes: 0, minutesPerUnit: 45, skippable: false, load: "heavy" },
      { key: "polish", name: "見直して体裁を整える", todo: "推敲し、引用・参考文献・誤字・書式を確かめる。", fixedMinutes: 15, minutesPerUnit: 15, skippable: false, load: "light" },
    ],
    sources: [
      { title: "Steps for writing assignments - my.UQ - University of Queensland", url: "https://my.uq.edu.au/information-and-services/student-support/study-skills/assignment-writing/steps-writing-assignments?p=4" },
      { title: "Tertiary Essay Writing (University of Melbourne, Academic Skills Unit)", url: "https://www.slideshare.net/FinniRice/academic-skills-unit-tertiary-essay-writing" },
      { title: "How Long Does It Take to Write a 1000 Word Essay? | Immerse Education", url: "https://www.immerse.education/university-preparation/academic-writing/how-long-does-it-take-to-write-1000-word-essay/" },
    ],
    hearingQuestions: [
      "何字(または何ページ)のレポートですか?",
      "資料はもう集まっていますか、これから調べますか?",
      "構成や下書きはどこまで進んでいますか?",
    ],
  },
  {
    kind: "literature", label: "文献読み", unit: "本", defaultQuantity: 5, maxQuantity: 20,
    phases: [
      { key: "search", name: "候補を探して絞る", todo: "検索語を決めて候補を集め、題名と要旨でふるいにかける。", fixedMinutes: 30, minutesPerUnit: 3, skippable: true, load: "light" },
      { key: "skim", name: "ざっと読んで選ぶ", todo: "題名・要旨・序論・結論を見て、精読するかを決める。", fixedMinutes: 0, minutesPerUnit: 10, skippable: false, load: "normal" },
      { key: "read", name: "精読する", todo: "図表と本文を丁寧に読み、主張と根拠をつかむ。", fixedMinutes: 0, minutesPerUnit: 45, skippable: true, load: "heavy" },
      { key: "notes", name: "メモを書く", todo: "1本ごとに要点・手法・結果・自分との関係を書き残す。", fixedMinutes: 0, minutesPerUnit: 10, skippable: true, load: "normal" },
      { key: "summary", name: "整理してまとめる", todo: "読んだ文献を比較表や文献リストにまとめ、次に読むものを決める。", fixedMinutes: 30, minutesPerUnit: 5, skippable: true, load: "normal" },
    ],
    sources: [
      { title: "S. Keshav, How to Read a Paper (ACM SIGCOMM Computer Communication Review, 2007)", url: "https://www.cs.princeton.edu/courses/archive/fall10/cos597B/papers/howtoread-keshav.pdf" },
      { title: "Tenopir et al. (2015) Scholarly article seeking, reading, and use (Learned Publishing)", url: "https://trace.tennessee.edu/entities/publication/fdd65b85-1d78-4119-baec-25d996c91ea5" },
      { title: "Rice University Center for Teaching Excellence: Course Workload Estimator", url: "https://cte.rice.edu/workload" },
    ],
    hearingQuestions: [
      "読む論文は何本ですか? もう決まっていますか、それとも探すところからですか?",
      "ざっと目を通すだけですか、それとも中身をしっかり理解したいですか?",
      "英語の論文ですか? 読んだあとにまとめや発表資料は作りますか?",
    ],
  },
  {
    kind: "exam", label: "試験勉強", unit: "講義1回分", defaultQuantity: 15, maxQuantity: 30,
    phases: [
      { key: "scope", name: "範囲を確認して計画する", todo: "試験範囲と形式を確かめ、試験日から逆算して日ごとに割り振る。", fixedMinutes: 30, minutesPerUnit: 0, skippable: false, load: "light" },
      { key: "read", name: "資料を読んで整理する", todo: "講義資料とノートを1周読み、要点と分からない所を洗い出す。", fixedMinutes: 0, minutesPerUnit: 20, skippable: true, load: "normal" },
      { key: "practice", name: "問題演習をする", todo: "何も見ずに問題を解き、思い出せない所を確かめる。", fixedMinutes: 60, minutesPerUnit: 30, skippable: false, load: "heavy" },
      { key: "spaced", name: "間隔をあけて復習する", todo: "日をあけて、間違えた所と思い出せなかった所だけをもう一度解く。", fixedMinutes: 0, minutesPerUnit: 10, skippable: true, load: "normal" },
      { key: "final", name: "直前に総復習する", todo: "弱点のリストと頻出事項だけを見直す。新しい範囲には手を広げない。", fixedMinutes: 30, minutesPerUnit: 5, skippable: true, load: "light" },
    ],
    sources: [
      { title: "Cepeda et al. (2008) Spacing effects in learning: a temporal ridgeline of optimal retention (Psychological Science)", url: "https://pubmed.ncbi.nlm.nih.gov/19076480/" },
      { title: "Dunlosky et al. (2013) Improving Students' Learning With Effective Learning Techniques", url: "https://pubmed.ncbi.nlm.nih.gov/26173288/" },
      { title: "Roediger & Karpicke (2006) Test-enhanced learning (Psychological Science)", url: "https://pubmed.ncbi.nlm.nih.gov/16507066/" },
      { title: "文部科学省 Q3(単位制度の説明)", url: "https://www.mext.go.jp/a_menu/koutou/daigaku/04052801/003.htm" },
    ],
    hearingQuestions: [
      "試験範囲は講義何回分(または何章)ですか?",
      "試験まであと何日ありますか?",
      "過去問や演習問題は手元にありますか?",
    ],
  },
  {
    kind: "problemset", label: "問題演習", unit: "問", defaultQuantity: 8, maxQuantity: 100,
    phases: [
      { key: "scope", name: "範囲を見返す", todo: "問題文と該当範囲のノート・教科書を見返す。", fixedMinutes: 15, minutesPerUnit: 0, skippable: true, load: "light" },
      { key: "solve", name: "自力で解く", todo: "資料を見ずに、まず自分の力で解いてみる。", fixedMinutes: 0, minutesPerUnit: 15, skippable: false, load: "heavy" },
      { key: "stuck", name: "詰まった問を調べる", todo: "解けなかった問を、教科書や解説で調べて解き直す。", fixedMinutes: 0, minutesPerUnit: 3, skippable: true, load: "normal" },
      { key: "check", name: "答え合わせをする", todo: "答えと見比べ、計算と条件の見落としを直す。", fixedMinutes: 5, minutesPerUnit: 2, skippable: false, load: "normal" },
      { key: "submit", name: "清書して提出する", todo: "読みやすく清書し、スキャンやアップロードまで済ませる。", fixedMinutes: 10, minutesPerUnit: 0, skippable: true, load: "light" },
    ],
    sources: [
      { title: "OpenStax: Managing Time and Priorities Guide", url: "https://assets.openstax.org/oscms-prodcms/media/documents/OpenStax.Managing.Time.and.Priorities.Guide_soca7RP.pdf" },
      { title: "Caltech CTLO: Homework as Assessment", url: "https://ctlo.caltech.edu/aboutctlo/whoweserve/undergraduates/learning-resources/learning/homework-as-assessment" },
      { title: "Penn Weingarten Center: 6 hours per week for solving problem sets", url: "https://weingartencenter.universitylife.upenn.edu/6-hours-per-week-for-solving-problem-sets/" },
    ],
    hearingQuestions: [
      "全部で何問ありますか?",
      "1問は何分くらいかかりそうですか? 計算や証明のような重い問題ですか、短答ですか?",
      "提出は清書やアップロードが必要ですか?",
    ],
  },
  {
    kind: "rehearsal", label: "発表練習", unit: "分", defaultQuantity: 15, maxQuantity: 120,
    phases: [
      { key: "flow", name: "話す流れを整える", todo: "話す順番とつなぎの言葉を確かめる。", fixedMinutes: 5, minutesPerUnit: 1, skippable: true, load: "normal" },
      { key: "run", name: "声に出して通す", todo: "時間を計りながら通しで話す。2〜3回を目安にする。", fixedMinutes: 5, minutesPerUnit: 3, skippable: false, load: "normal" },
      { key: "questions", name: "想定質問を考える", todo: "聞かれそうなことを書き出し、答えを短く用意する。", fixedMinutes: 10, minutesPerUnit: 0.5, skippable: true, load: "light" },
      { key: "fix", name: "直しを入れる", todo: "通して気づいた詰まりや時間超過を、資料と話し方で直す。", fixedMinutes: 5, minutesPerUnit: 0.5, skippable: true, load: "light" },
    ],
    sources: [
      { title: "Simon Willison: How long does it usually take you to prepare a presentation?", url: "https://simonwillison.net/2013/Nov/13/how-long-does-it" },
      { title: "琉球大学 ラーニング・サポートデスク「パワーポイントで発表しよう!」(2021)", url: "https://www.lib.u-ryukyu.ac.jp/lib_uploadfile/learning_support/2021/2021-011_ppt_presen.pdf" },
    ],
    hearingQuestions: [
      "発表は何分ですか?",
      "通しで何回くらい練習しますか?",
      "質疑応答はありますか?",
    ],
  },
  {
    kind: "meeting", label: "発表・会議の準備", unit: "分", defaultQuantity: 10, maxQuantity: 120,
    phases: [
      { key: "outline", name: "構成を決める", todo: "伝えたいことと話す順番を決める。", fixedMinutes: 20, minutesPerUnit: 3, skippable: false, load: "heavy" },
      { key: "build", name: "スライドを作る", todo: "決めた順番に沿って資料を作る。既存の資料を使うなら省く。", fixedMinutes: 10, minutesPerUnit: 8, skippable: true, load: "normal" },
      { key: "review", name: "見直す", todo: "資料に合わせて一度話し、重複や抜けを直す。", fixedMinutes: 10, minutesPerUnit: 1.5, skippable: true, load: "light" },
      { key: "minutes", name: "議事録をまとめる", todo: "決まったことと次にやることを書き出して共有する。", fixedMinutes: 10, minutesPerUnit: 1, skippable: true, load: "normal" },
    ],
    sources: [
      { title: "Simon Willison: How long does it usually take you to prepare a presentation?", url: "https://simonwillison.net/2013/Nov/13/how-long-does-it" },
      { title: "琉球大学 ラーニング・サポートデスク「パワーポイントで発表しよう!」(2021)", url: "https://www.lib.u-ryukyu.ac.jp/lib_uploadfile/learning_support/2021/2021-011_ppt_presen.pdf" },
      { title: "DIME 掲載 PKSHA Infinity「YOMEL ご利用状況アンケート」", url: "https://dime.jp/company_news/detail/?pr=2785407" },
    ],
    hearingQuestions: [
      "発表は何分ですか?(会議だけなら会議は何分ですか?)",
      "スライドは一から作りますか、前のものを直しますか、それとも使いませんか?",
      "議事録は自分が書きますか?",
    ],
  },
  {
    kind: "proposal", label: "企画書・申請書", unit: "ページ", defaultQuantity: 3, maxQuantity: 30,
    phases: [
      { key: "goal", name: "狙いと条件を確認する", todo: "目的・読む人・分量・締切・書式を確かめ、伝えたいことを1文にする。", fixedMinutes: 15, minutesPerUnit: 0, skippable: false, load: "light" },
      { key: "material", name: "材料を集める", todo: "根拠になるデータや事例、過去の資料を集める。", fixedMinutes: 20, minutesPerUnit: 15, skippable: true, load: "normal" },
      { key: "outline", name: "構成を決める", todo: "見出しと、各ページで言うことを箇条書きにする。", fixedMinutes: 10, minutesPerUnit: 5, skippable: true, load: "normal" },
      { key: "draft", name: "書く", todo: "構成に沿って最後まで書き切る。", fixedMinutes: 0, minutesPerUnit: 40, skippable: false, load: "heavy" },
      { key: "polish", name: "見直して整える", todo: "読み返して直し、誤字・数字・書式を確かめる。", fixedMinutes: 10, minutesPerUnit: 10, skippable: false, load: "light" },
    ],
    sources: [
      { title: "Steps for writing assignments - my.UQ - University of Queensland", url: "https://my.uq.edu.au/information-and-services/student-support/study-skills/assignment-writing/steps-writing-assignments?p=4" },
      { title: "Assignment Calculator - Leeds Beckett University Library", url: "https://library.leedsbeckett.ac.uk/apps/assignmentcalc" },
    ],
    hearingQuestions: [
      "何ページくらいになりそうですか?",
      "材料はもう集まっていますか、これから集めますか?",
      "誰かに見てもらってから出しますか?",
    ],
  },
  {
    kind: "admin", label: "事務・連絡", unit: "件", defaultQuantity: 5, maxQuantity: 100,
    phases: [
      { key: "list", name: "洗い出して優先づける", todo: "未対応の件を並べ、期限の近い順に決める。", fixedMinutes: 2, minutesPerUnit: 0.5, skippable: true, load: "light" },
      { key: "check", name: "内容を確認して情報を集める", todo: "届いた連絡や要項を読み、必要な情報や書類をそろえる。", fixedMinutes: 0, minutesPerUnit: 2, skippable: false, load: "normal" },
      { key: "write", name: "返信や記入をする", todo: "返信の文面や申請書・フォームの記入を済ませる。", fixedMinutes: 0, minutesPerUnit: 6, skippable: false, load: "heavy" },
      { key: "send", name: "見直して送る", todo: "宛先・添付・期日を確かめて送る。", fixedMinutes: 0, minutesPerUnit: 1, skippable: false, load: "light" },
      { key: "record", name: "記録して返信待ちを管理する", todo: "送った件を控え、返事待ちと次の期限を予定に入れる。", fixedMinutes: 2, minutesPerUnit: 0.5, skippable: true, load: "light" },
    ],
    sources: [
      { title: "ビジネスメール実態調査2026(一般社団法人日本ビジネスメール協会)", url: "https://businessmail.or.jp/research/2026-result/" },
      { title: "ビジネスメール実態調査の報道(INTERNET Watch、2017年6月5日公開)", url: "https://internet.watch.impress.co.jp/docs/news/1063550.html" },
    ],
    hearingQuestions: [
      "返すメールや連絡は、いま何件ありますか?",
      "その中に、申請書や書類の提出のような手続きは何件ありますか?",
      "調べたり誰かに確認したりしないと書けない件はありますか?",
    ],
  },
  {
    kind: "coordination", label: "日程・連絡の調整", unit: "相手", defaultQuantity: 3, maxQuantity: 30,
    phases: [
      { key: "organize", name: "目的と候補を整理する", todo: "決めたいことと、出せる日時や条件の候補を書き出す。", fixedMinutes: 10, minutesPerUnit: 0, skippable: false, load: "light" },
      { key: "contact", name: "連絡を送る", todo: "相手ごとに依頼や日程の連絡文を書いて送る。", fixedMinutes: 0, minutesPerUnit: 6, skippable: false, load: "normal" },
      { key: "followup", name: "返事を確認して調整する", todo: "返事を読み、食い違いがあれば候補を出し直す。", fixedMinutes: 0, minutesPerUnit: 4, skippable: true, load: "normal" },
      { key: "share", name: "決まったことを共有して記録する", todo: "決まった内容を関係者に伝え、予定に入れる。", fixedMinutes: 5, minutesPerUnit: 2, skippable: true, load: "light" },
    ],
    sources: [
      { title: "ビジネスメール実態調査2026(一般社団法人日本ビジネスメール協会)", url: "https://businessmail.or.jp/research/2026-result/" },
    ],
    hearingQuestions: [
      "何人(何団体)と調整しますか?",
      "日程の調整が必要ですか、それとも依頼や連絡だけですか?",
      "すでに返事待ちの相手はいますか?",
    ],
  },
];

export function taskKindSpec(kind: TaskKind): TaskKindSpec {
  const spec = TASK_KIND_TABLE.find(entry => entry.kind === kind);
  if (spec === undefined) throw new RangeError(`unknown task kind: ${kind}`);
  return spec;
}
