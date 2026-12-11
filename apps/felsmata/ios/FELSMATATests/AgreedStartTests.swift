import Foundation
import Testing
@testable import FELSMATA

struct AgreedStartTests {
    private let now = Date(timeIntervalSince1970: 1_797_000_000)
    private let calendar: Calendar = {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Asia/Tokyo") ?? .gmt
        return calendar
    }()

    private func row(_ title: String, plannedIn minutes: Double? = nil, status: String = "open") -> TaskDTO {
        TaskDTO(id: UUID(), categoryId: nil, title: title, goal: "", dueAt: nil,
                plannedAt: minutes.map { now.addingTimeInterval($0 * 60) }, load: "normal",
                status: status, source: "call", createdAt: now, completedAt: nil, fmTaskSteps: [])
    }

    private func plan(_ blocks: [(UUID, Double)]) -> DayPlanDTO {
        DayPlanDTO(date: "2026-12-12", level: "steady",
                   blocks: blocks.map { taskID, minutes in
                       let start = now.addingTimeInterval(minutes * 60)
                       return PlanBlock(kind: "focus", start: start.timeIntervalSince1970 * 1000,
                                        end: start.addingTimeInterval(1500).timeIntervalSince1970 * 1000,
                                        taskId: taskID, stepId: nil, title: "一歩")
                   },
                   events: [], windDownAt: now.addingTimeInterval(36_000), bedtimeAt: now.addingTimeInterval(40_000),
                   sleepDebtMinutes: 0)
    }

    @Test func agreedStartsComeFirstAndReplaceThatTasksPlanBlock() {
        let slides = row("英語のスライド", plannedIn: 3 * 24 * 60)
        let math = row("数学の課題")
        let done = row("済んだ課題", plannedIn: 30, status: "done")
        let reminders = FocusReminders.reminders(plan: plan([(slides.id, 60), (math.id, 120), (done.id, 30)]),
                                                 tasks: [slides, math, done], now: now)
        #expect(reminders.map(\.title) == ["数学の課題", "英語のスライド"])
        #expect(reminders.last?.at == slides.plannedAt)
        #expect(reminders.last?.body == FocusReminders.agreedBody)
        #expect(reminders.first?.body == "一歩")
    }

    @Test func passedOrImminentStartsAreSkipped() {
        let soon = row("すぐ", plannedIn: 0.5)
        let past = row("過ぎた", plannedIn: -10)
        #expect(FocusReminders.reminders(plan: plan([]), tasks: [soon, past], now: now).isEmpty)
    }

    @Test func startLabelShowsTimeTodayAndDateLater() {
        let today = calendar.date(bySettingHour: 23, minute: 55, second: 0, of: now) ?? now
        #expect(TaskMapping.startText(today, now: now, calendar: calendar) == "23:55")
        let tomorrow = today.addingTimeInterval(24 * 3600)
        #expect(TaskMapping.startText(tomorrow, now: now, calendar: calendar) == "明日 23:55")
        #expect(TaskMapping.startText(now.addingTimeInterval(-60), now: now, calendar: calendar) == nil)
        #expect(TaskMapping.startText(nil, now: now, calendar: calendar) == nil)
    }
}
