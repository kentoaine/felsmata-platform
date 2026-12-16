import Foundation

/// 設定の説明文。何を端末に置き、何を送り、何を保存しないかを、事実のとおりに書く。
/// 健康に関する文言では診断・治療・効果を断定しない。
enum SettingsCopy {
    static let wakeSharing = "電話の時刻を決めるため、曜日ごとのふだんの起床の目安（15分単位）をサーバーに送ります。"

    static let healthFooter = """
    睡眠・心拍・心拍変動・呼吸数を読みます。睡眠の時刻や長さ、心拍などの実測値はこのiPhoneから送りません。\
    サーバーには、目安の点数と段階、休息の提案や負荷を抑えるための印を送ります。印は保存しません。\(wakeSharing)\
    目安の段階は、あなたが選んだチームにだけ見せられます。
    """

    static let cycleFooter = """
    オンにするまで読みません。前日と当日に、今日は負荷を抑える日にするかどうかの判断だけに使います。\
    記録の日付はこのiPhoneの中で扱い、サーバーには送らず、保存もしません。
    """

    static let dataFooter = """
    Appleヘルスケアの実測値は、このiPhoneの中にだけ置きます。\
    通話の文字起こしは、話の整理と確認の項目を作るときだけ送り、サーバーに保存しません。
    """

    static let healthUsage = """
    睡眠・心拍・心拍変動・呼吸数を読み取り、今日の余裕の目安と計画の組み方に使います。月経の記録は、設定でオンにしたときだけ読み取ります。\
    睡眠の時刻や長さ、心拍などの実測値と月経の記録の日付は、このiPhoneの中に置きます。\
    サーバーには、目安の点数と段階、休息の提案や負荷を抑えるための印を送ります。印は保存しません。\(wakeSharing)
    """

    static let elevenLabs = "通話の音声、呼び名、タスクの題名、予定の時間帯、余裕の段階、通話の要約や承認済みの記憶を使って話します。同意があるときだけ、今日の予定の名前も使います。"
    static let openAI = "通話の文字起こし、タスクの題名、承認済みの記憶から、話を整理し、タスクを分けます。"
    static let anthropic = "通話の文字起こしと承認済みの長期の記憶から、覚えておくことの変更を提案します。"
    static let typeSafe = "電話の種類、時間帯、タスク・締切・集中の数、案の詰まり具合、開始時刻の合意と実績の区分から、話の進め方を選びます。"
    static let calendarSharing = "同意すると、計画と通話のために、通話を始めるときだけ今日の予定の名前をサーバーと ElevenLabs に送ります。"
    static let placeSharing = "「AI の利用」に同意し、位置情報を許可したときだけ、計画と通話のために場所の区分（自宅・学校や職場・外のどれか）と確認時刻をサーバーに送ります。この同期では位置の座標や場所の名前は送りません。"
    static let aiPrivacy = """
    \(calendarSharing)\(placeSharing)
    AI の利用がオフでも、\(wakeSharing)心拍などの健康の実測値は送りません。
    話した内容は音声や文字起こしに含まれます。通話で話した場所の名前や予定のタイトルも、承認した記憶に含まれる場合は次の通話やタスクの整理に使います。
    """
    static let aiChoice = "オフでも、カレンダーから予定の名前を送らずに通話できます。同意は設定でいつでも取り消せます。"

    static var all: [String] {
        [healthFooter, cycleFooter, dataFooter, healthUsage, elevenLabs, openAI, anthropic, typeSafe, aiPrivacy, aiChoice]
    }
}
