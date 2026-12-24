import Foundation
import UserNotifications

/// 声をかけてよい時間。起きてから寝る準備までのうち、予定と移動と集中を除く。
struct QuestionHours: Equatable {
    /// 移動しているとみなす、予定の前後の長さ。
    static let travel: TimeInterval = 15 * 60

    let awake: Range<Date>
    var busy: [Range<Date>] = []
    var occupied = false

    func first(from start: Date, until end: Date?) -> Date? {
        guard !occupied else { return nil }
        var at = max(start, awake.lowerBound)
        for span in busy.sorted(by: { $0.lowerBound < $1.lowerBound }) where span.contains(at) { at = span.upperBound }
        return at < min(end ?? awake.upperBound, awake.upperBound) ? at : nil
    }
}

extension QuestionHours {
    init?(plan: DayPlanDTO, wakeMinutes: Int, events: [BusyInterval], blocks: [LifeBlock], occupied: Bool) {
        guard let midnight = Timestamp.date(day: plan.date, calendar: Timestamp.planCalendar) else { return nil }
        let wake = midnight.addingTimeInterval(TimeInterval(wakeMinutes * 60))
        guard wake < plan.windDownAt else { return nil }
        let day = wake..<plan.windDownAt
        let kept = LifeBlockSchedule.occurrences(of: blocks.filter { $0.blocksTasks || $0.blocksCalls }, in: day, calendarEvents: events)
        let spans = events.filter { $0.start < $0.end }.map { $0.start..<$0.end } + kept.map { $0.start..<$0.end }
        self.init(awake: day, busy: spans.map {
            $0.lowerBound.addingTimeInterval(-Self.travel)..<$0.upperBound.addingTimeInterval(Self.travel)
        }, occupied: occupied)
    }
}

/// 通知の予約と、出した通知への反応。出した分は、続けて無反応かを見る2件だけ残す。
struct QuestionLog: Codable, Equatable {
    struct Notice: Codable, Equatable {
        let question: String
        let at: Date
        var responded = false
    }

    static let quietDays = 7
    private(set) var notices: [Notice] = []

    func sent(at now: Date) -> [Notice] { notices.filter { $0.at <= now } }

    /// 1日1回まで。2回続けて無反応なら、7日のあいだ休む。
    func isQuiet(at now: Date) -> Bool {
        let sent = sent(at: now).suffix(2), day = Timestamp.planDay(now)
        guard let last = sent.last else { return false }
        if Timestamp.planDay(last.at) == day { return true }
        return sent.count == 2 && sent.allSatisfy { !$0.responded }
            && day < Timestamp.planDay(last.at.addingTimeInterval(TimeInterval(Self.quietDays * 86_400)))
    }

    /// 次の予約を1つだけ持つ。同じ質問の予約は、その時刻に出してよいあいだ動かさない。
    mutating func reserve(_ question: String?, closesAt: Date? = nil, hours: QuestionHours?, now: Date) -> Date? {
        let reserved = notices.first { $0.at > now && $0.question == question }
        notices = Array(sent(at: now).suffix(2))
        guard let question, let hours, !isQuiet(at: now) else { return nil }
        let kept = reserved.flatMap { hours.first(from: $0.at, until: closesAt) == $0.at ? $0.at : nil }
        guard let at = kept ?? hours.first(from: now.addingTimeInterval(QuestionNotices.lead), until: closesAt) else { return nil }
        notices.append(Notice(question: question, at: at))
        return at
    }

    mutating func respond(to question: String, now: Date) {
        for index in notices.indices where notices[index].question == question && notices[index].at <= now {
            notices[index].responded = true
        }
    }
}

struct QuestionDelivery {
    var enabled: () async -> Bool
    var add: (UNNotificationRequest) async throws -> Void
    var remove: (_ id: String, _ delivered: Bool) -> Void

    static let live = QuestionDelivery(
        enabled: ReminderAccess.canDeliver,
        add: { try await UNUserNotificationCenter.current().add($0) },
        remove: { id, delivered in
            let center = UNUserNotificationCenter.current()
            center.removePendingNotificationRequests(withIdentifiers: [id])
            if delivered { center.removeDeliveredNotifications(withIdentifiers: [id]) }
        })
    static let off = QuestionDelivery(enabled: { false }, add: { _ in }, remove: { _, _ in })
}

/// 計画が変わる質問を、通知で1日1回まで知らせる。
@MainActor
final class QuestionNotices {
    static let category = "QUESTION"
    /// 計画を読み直してから知らせるまで。開いている画面でそのまま答えられる間を空ける。
    nonisolated static let lead: TimeInterval = 10 * 60

    var delivery: QuestionDelivery
    let identifier: String
    private var log: QuestionLog
    private var writing: Task<Void, Never>?
    private let key: String?
    private let defaults: UserDefaults

    init(owner: UUID?, defaults: UserDefaults = .standard) {
        self.defaults = defaults
        key = owner.map { "question.notices.\($0.uuidString)" }
        identifier = "question-" + (owner?.uuidString ?? "")
        delivery = owner == nil ? .off : .live
        log = key.flatMap { defaults.data(forKey: $0) }
            .flatMap { try? JSONDecoder().decode(QuestionLog.self, from: $0) } ?? QuestionLog()
    }

    /// 予約を、いま声をかけてよい質問と空きに合わせる。質問が無い・許可が無いときは取り消す。
    func update(_ question: DayDecision.Question?, task: String?, hours: QuestionHours?, now: Date) async {
        await inOrder { [self] in
            let allowed = await delivery.enabled()
            let at = log.reserve(allowed ? question?.id : nil, closesAt: question?.closesAt, hours: hours, now: now)
            save()
            guard let question, let at else {
                delivery.remove(identifier, log.sent(at: now).last?.question != question?.id)
                return
            }
            do {
                try await delivery.add(request(for: question, task: task, after: at.timeIntervalSince(now)))
            } catch {
                _ = log.reserve(nil, hours: nil, now: now)
                save()
                Store.logger.error("question_notice_failed")
            }
        }
    }

    func respond(to question: String, now: Date) {
        log.respond(to: question, now: now)
        save()
    }

    func erase() async {
        await inOrder { [self] in
            log = QuestionLog()
            if let key { defaults.removeObject(forKey: key) }
            delivery.remove(identifier, true)
        }
    }

    /// 後から来た変更が先の書き込みに負けないよう、来た順に1つずつ行う。
    private func inOrder(_ work: @escaping @MainActor () async -> Void) async {
        let previous = writing
        let write = Task {
            await previous?.value
            await work()
        }
        writing = write
        await write.value
    }

    private func save() {
        guard let key, let data = try? JSONEncoder().encode(log) else { return }
        defaults.set(data, forKey: key)
    }

    private func request(for question: DayDecision.Question, task: String?, after interval: TimeInterval) -> UNNotificationRequest {
        let content = UNMutableNotificationContent()
        content.title = HomeCopy.questionTitle(question.topic, task: task)
        content.body = HomeCopy.questionBody
        content.sound = .default
        content.categoryIdentifier = Self.category
        content.userInfo = ["questionId": question.id]
        return UNNotificationRequest(identifier: identifier, content: content,
                                     trigger: UNTimeIntervalNotificationTrigger(timeInterval: interval, repeats: false))
    }

    /// この利用者に出した通知なら、聞いた質問の id。
    func question(in request: UNNotificationRequest) -> String? {
        guard request.identifier == identifier, request.content.categoryIdentifier == Self.category else { return nil }
        return request.content.userInfo["questionId"] as? String
    }
}

extension Store {
    /// 今日の計画に付いた、まだ答えられる質問。
    var question: DayDecision.Question? {
        let now = sources.now()
        guard let question = currentPlan(at: now)?.decision?.question, question.isOpen(at: now),
              question.taskId.map({ !mutedTasks(at: now).contains($0) }) ?? true else { return nil }
        return question
    }

    /// 通知と通話でも聞く質問。計画が変わるとサーバーが判断したものだけ。
    var callQuestion: DayDecision.Question? { question.flatMap { $0.contact ? $0 : nil } }

    func updateQuestionNotice() async {
        guard !schedulingStopped else { return }
        let hours = profile.flatMap { profile in
            plan.flatMap { plan in
                QuestionHours(plan: plan, wakeMinutes: profile.wakeMinutes, events: events, blocks: lifeBlocks,
                              occupied: focus != nil || activeCall != nil)
            }
        }
        let asked = callQuestion
        await questionNotices.update(asked, task: asked?.taskId.flatMap { task($0)?.title }, hours: hours, now: sources.now())
    }

    func talk(about question: DayDecision.Question) {
        questionNotices.respond(to: question.id, now: sources.now())
        startCall()
    }

    /// 通知から、ホームの質問のカードを開く。
    func openQuestion(from request: UNNotificationRequest) {
        guard let id = questionNotices.question(in: request) else { return }
        questionNotices.respond(to: id, now: sources.now())
        showsSettings = false
        showsCapacity = false
        tab = .home
        openedQuestion = id
    }
}
