import Foundation

/// 前日・当日の区別。理由として外へ出すものではなく、`EaseSignal` の中だけで使う。
enum CycleDay: Equatable {
    case none, eve, start
}

/// 月経の前日・当日の傾向から「今日は負荷を抑える」印を端末の中で決める。印は `RestLevel` に畳み、
/// 理由は外に出さない。周期の日付は引数として受けるだけで、保存も送信もしない。
enum EaseSignal {
    static let edgeDropPoints = 8.0
    static let minimumCycles = 3
    static let recentCycles = 6
    static let plausibleCycleLength = 15...60
    static let minimumOtherDays = 5

    static func easeToday(cycleEnabled: Bool, tendency: Bool, cycle: CycleDay) -> Bool {
        cycleEnabled && tendency && cycle != .none
    }

    // MARK: - 月経の周期

    /// 今日が開始日(記録または予測)なら `.start`、予測開始日の前日なら `.eve`。
    /// 予測は直近の周期長の中央値。予測日が過ぎたまま記録が無いときは先へ進めず、印を出さない。
    static func cycleDay(starts: [String], today: String) -> CycleDay {
        guard let todayIndex = dayIndex(today) else { return .none }
        let indices = sortedStarts(starts, upTo: todayIndex + 1)
        if indices.contains(todayIndex) { return .start }
        guard let last = indices.last, let length = medianLength(indices) else { return .none }
        let predicted = last + length
        if predicted == todayIndex { return .start }
        return predicted == todayIndex + 1 ? .eve : .none
    }

    /// 直近3周期以上で、前日・当日の点数の中央値が、その周期の他の日より8点以上低い周期が3分の2以上。
    static func hasTendency(starts: [String], scores: [String: Int], today: String) -> Bool {
        guard let todayIndex = dayIndex(today) else { return false }
        let indices = sortedStarts(starts, upTo: todayIndex + 1)
        let byDay = Dictionary(scores.compactMap { day, score in dayIndex(day).map { ($0, Double(score)) } }) { first, _ in first }
        var evaluated = 0
        var lowered = 0
        for position in indices.indices.suffix(recentCycles) where position > 0 {
            let begin = indices[position - 1]
            let end = indices[position]
            guard plausibleCycleLength.contains(end - begin) else { continue }
            let edge = [end - 1, end].compactMap { byDay[$0] }
            let others = (begin..<(end - 1)).compactMap { byDay[$0] }
            guard !edge.isEmpty, others.count >= minimumOtherDays, let edgeMedian = median(edge), let otherMedian = median(others) else { continue }
            evaluated += 1
            if otherMedian - edgeMedian >= edgeDropPoints { lowered += 1 }
        }
        return evaluated >= minimumCycles && lowered * 3 >= evaluated * 2
    }

    private static func sortedStarts(_ starts: [String], upTo limit: Int) -> [Int] {
        Array(Set(starts.compactMap(dayIndex).filter { $0 < limit })).sorted()
    }

    private static func medianLength(_ starts: [Int]) -> Int? {
        let lengths = zip(starts, starts.dropFirst()).map { $1 - $0 }.suffix(recentCycles).filter(plausibleCycleLength.contains)
        guard let middle = median(lengths.map(Double.init)) else { return nil }
        return Int(middle.rounded(.up))
    }

    static func median(_ values: [Double]) -> Double? {
        guard !values.isEmpty else { return nil }
        let sorted = values.sorted()
        let middle = sorted.count / 2
        return sorted.count % 2 == 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2
    }

    /// 通し日から yyyy-MM-dd に戻す。
    static func dayString(_ index: Int) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        return Timestamp.day(Date(timeIntervalSince1970: Double(index) * 86_400), calendar: calendar)
    }

    static func dayString(_ offset: Int, before day: String) -> String {
        dayString((dayIndex(day) ?? 0) - offset)
    }

    /// yyyy-MM-dd を、UTC の暦で数えた通し日にする。端末のタイムゾーンに左右されない日数の計算用。
    static func dayIndex(_ day: String) -> Int? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(secondsFromGMT: 0) ?? .gmt
        guard let date = calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2])) else { return nil }
        return Int(date.timeIntervalSince1970 / 86_400)
    }
}
