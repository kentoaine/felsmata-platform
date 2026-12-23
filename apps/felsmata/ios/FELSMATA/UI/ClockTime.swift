import Foundation

enum ClockTime {
    static func date(minutes: Int, calendar: Calendar = .current) -> Date {
        calendar.startOfDay(for: .now).addingTimeInterval(TimeInterval((minutes % 1440) * 60))
    }

    static func minutes(_ date: Date, calendar: Calendar = .current) -> Int {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        return (parts.hour ?? 0) * 60 + (parts.minute ?? 0)
    }

    /// 就寝は 20:00〜翌 4:00 の範囲で、深夜 0 時以降を 24 時間より先の分として表す。
    static func bedtimeMinutes(_ date: Date) -> Int {
        let value = minutes(date)
        return min(1680, max(1200, value < 720 ? value + 1440 : value))
    }

    /// 夜の電話は 18:00〜翌 2:00。
    static func eveningMinutes(_ date: Date) -> Int {
        let value = minutes(date)
        return min(1560, max(1080, value < 720 ? value + 1440 : value))
    }

    static func text(_ date: Date) -> String {
        let value = minutes(date)
        return String(format: "%d:%02d", value / 60, value % 60)
    }

    static func text(minutes: Int) -> String {
        String(format: "%d:%02d", (minutes % 1440) / 60, minutes % 60)
    }

    static func duration(minutes: Int) -> String {
        guard minutes >= 60 else { return "\(minutes)分" }
        return minutes % 60 == 0 ? "\(minutes / 60)時間" : "\(minutes / 60)時間\(minutes % 60)分"
    }
}
