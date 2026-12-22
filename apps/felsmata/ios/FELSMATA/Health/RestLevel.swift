import Foundation

/// 昨夜の睡眠を、本人のふだんと比べた段階。サーバーに渡すのはこの区分だけで、時間は渡さない。
enum RestLevel: String, Codable, Equatable {
    case usual, short, unknown
    case veryShort = "very_short"

    static let baselineNights = 7
    static let minimumNights = 3
    static let floorMinutes = 360.0

    /// 基準は6時間と、昨夜より前の7夜の中央値の長いほう。昨夜か基準が無ければ「わからない」。
    static func judge(metrics: [DailyMetrics], day: String) -> RestLevel {
        func recorded(_ minutes: Double?) -> Double? { minutes.flatMap { $0.isFinite && $0 > 0 ? $0 : nil } }
        guard let today = EaseSignal.dayIndex(day),
              let slept = recorded(metrics.first { $0.day == day }?.sleepMinutes) else { return .unknown }
        let before = metrics.compactMap { row -> Double? in
            guard let index = EaseSignal.dayIndex(row.day), (today - baselineNights..<today).contains(index) else { return nil }
            return recorded(row.sleepMinutes)
        }
        guard before.count >= minimumNights, let usual = EaseSignal.median(before) else { return .unknown }
        let shortage = max(floorMinutes, usual) - slept
        return shortage >= 120 ? .veryShort : shortage >= 60 ? .short : .usual
    }

    /// 負荷を抑える日は短めとして扱う。どちらが理由かは残さない。
    /// 睡眠がわからない日は、もともと短めより控えめに組むのでそのまま渡す。記録が無いのに短めなら、理由が知れてしまう。
    func easing(_ ease: Bool) -> RestLevel {
        ease && self == .usual ? .short : self
    }
}
