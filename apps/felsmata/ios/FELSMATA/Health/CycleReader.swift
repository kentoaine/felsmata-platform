import Foundation
import HealthKit

/// 月経の記録の読み取りの設定。保存するのはトグルと傾向の真偽だけで、周期の日付は置かない。
enum CycleSettings {
    static let enabledKey = "cycleReadEnabled"
    static let tendencyKey = "cycleTendency"

    static var isEnabled: Bool {
        get { UserDefaults.standard.bool(forKey: enabledKey) }
        set {
            UserDefaults.standard.set(newValue, forKey: enabledKey)
            if !newValue { tendency = false }
        }
    }

    static var tendency: Bool {
        get { UserDefaults.standard.bool(forKey: tendencyKey) }
        set { UserDefaults.standard.set(newValue, forKey: tendencyKey) }
    }
}

/// ヘルスケアの月経の記録から、周期の開始日を読む。読み取りだけで、結果は呼び出し側のメモリの中に留める。
struct CycleReader {
    private let store = HKHealthStore()

    private static let lookbackDays = 400

    func requestAccess() async throws {
        guard HealthReader.isAvailable else { return }
        try await store.requestAuthorization(toShare: [], read: [HKCategoryType(.menstrualFlow)])
    }

    /// 周期の開始日(yyyy-MM-dd)。古い順で重複はない。
    func cycleStarts(now: Date = .now) async throws -> [String] {
        guard HealthReader.isAvailable else { return [] }
        let calendar = Timestamp.localCalendar
        let start = calendar.date(byAdding: .day, value: -Self.lookbackDays, to: now) ?? now
        let descriptor = HKSampleQueryDescriptor(
            predicates: [.categorySample(type: HKCategoryType(.menstrualFlow), predicate: HKQuery.predicateForSamples(withStart: start, end: now))],
            sortDescriptors: [SortDescriptor(\.startDate)])
        let samples = try await descriptor.result(for: store)
        let days = samples.filter { ($0.metadata?[HKMetadataKeyMenstrualCycleStart] as? Bool) == true }
            .map { Timestamp.day($0.startDate, calendar: calendar) }
        return Array(Set(days)).sorted()
    }
}
