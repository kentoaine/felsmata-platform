import Foundation
import Testing
import UserNotifications
@testable import FELSMATA

/// 時計・予定・計画を渡して、通知の予約と取り消しだけを見る端末。
@MainActor
private final class Phone {
    var now: Date
    var events: [BusyInterval] = []
    var allowed = true
    private(set) var pending: UNNotificationRequest?
    private(set) var requests = 0
    private(set) var deliveredRemovals = 0
    private(set) var store: Store

    init(_ time: String = "2026-12-14T10:00:00+09:00", scene: SampleScene? = nil) throws {
        now = try #require(Timestamp.parse(time))
        let sample = try #require(SampleData.store(server: SampleServer(now: now, scene: scene), scene: scene))
        store = sample
        var sources = sample.sources
        sources.now = { [weak self] in self?.now ?? .distantPast }
        sources.events = { [weak self] from, to in (self?.events ?? []).filter { $0.end > from && $0.start < to } }
        store = Store(api: sample.api, database: sample.database, sources: sources)
        store.profile = ProfileDTO(userId: UUID(), displayName: "", lifeContext: "", bedtimeMinutes: 1440, wakeMinutes: 420,
                                   metricSources: MetricSources())
        record(store.questionNotices)
    }

    func record(_ notices: QuestionNotices) {
        notices.delivery = QuestionDelivery(
            enabled: { [weak self] in self?.allowed == true },
            add: { [weak self] request in
                self?.pending = request
                self?.requests += 1
            },
            remove: { [weak self] _, delivered in
                self?.pending = nil
                if delivered { self?.deliveredRemovals += 1 }
            })
    }

    func at(_ hour: Double) -> Date {
        Timestamp.planCalendar.startOfDay(for: now).addingTimeInterval(hour * 3600)
    }

    func question(_ id: String = "q1", contact: Bool = true, topic: DayDecision.Question.Topic? = .evening, task: UUID? = nil,
                  text: String = "夕方に予定がある？", expiresAt: Date? = nil) -> DayDecision.Question {
        .init(id: id, text: text, options: [.init(id: "a", label: "ある", outcome: "変わる")], topic: topic, taskId: task,
              contact: contact, expiresAt: expiresAt.map { $0.timeIntervalSince1970 * 1000 })
    }

    /// 計画を読み直したときと同じ順で、予定・計画・通知をそろえる。
    @discardableResult
    func read(_ question: DayDecision.Question?) async -> Date? {
        store.readPlanCalendar(now: now)
        store.plan = DayPlanDTO(date: Timestamp.planDay(now), level: "steady", blocks: [], events: [], windDownAt: at(23),
                                bedtimeAt: at(24), sleepDebtMinutes: 0, decision: DayDecision(question: question))
        await store.updateQuestionNotice()
        return reservedAt
    }

    var reservedAt: Date? {
        (pending?.trigger as? UNTimeIntervalNotificationTrigger).map { now.addingTimeInterval($0.timeInterval) }
    }
}

@MainActor
struct QuestionNoticeTests {
    @Test func aQuestionIsAnnouncedAtMostOnceADay() async throws {
        let phone = try Phone()
        let first = try #require(await phone.read(phone.question()))
        #expect(first == phone.at(10).addingTimeInterval(QuestionNotices.lead))

        phone.now = phone.at(10).addingTimeInterval(240)
        #expect(await phone.read(phone.question()) == first)

        phone.now = first
        let sent = phone.requests
        for (hour, id) in [(11.0, "q1"), (15, "q2"), (22, "q3")] {
            phone.now = phone.at(hour)
            await phone.read(phone.question(id))
        }
        #expect(phone.requests == sent)

        phone.now = phone.at(24 + 9)
        #expect(await phone.read(phone.question("q4")) != nil)
    }

    @Test func aDayWithoutAQuestionWorthAskingIsSilent() async throws {
        let phone = try Phone()
        await phone.read(nil)
        await phone.read(phone.question(contact: false))
        let old = try APIClient.decoder.decode(DayDecision.self, from: Data(#"""
        {"question":{"id":"q1","text":"毎週ある？","topic":"context","options":[{"id":"a","label":"ある","outcome":"変わる"}]}}
        """#.utf8))
        #expect(old.question?.contact == false && old.question?.expiresAt == nil)
        await phone.read(old.question)
        #expect(phone.requests == 0)
    }

    /// 予定の始まりと終わり、出る時刻（分）。どれも10時に計画を読む。
    @Test(arguments: [(570, 660, 675), (615, 660, 675), (480, 600, 615), (660, 720, 610), (420, 540, 610)])
    func eventsAndTheTravelAroundThemAreAvoided(start: Int, end: Int, expected: Int) async throws {
        let phone = try Phone()
        func at(_ minute: Int) -> Date { phone.at(0).addingTimeInterval(TimeInterval(minute * 60)) }
        phone.events = [BusyInterval(start: at(start), end: at(end), title: "講義")]
        #expect(await phone.read(phone.question()) == at(expected))
    }

    @Test func aTimeTheOwnerKeepsFreeIsAvoidedToo() async throws {
        let phone = try Phone()
        phone.store.lifeBlocks = [LifeBlock(kind: .other, name: "バイト", blocksCalls: false,
                                            schedule: .once(start: phone.at(9), end: phone.at(13)))]
        #expect(await phone.read(phone.question()) == phone.at(13.25))
    }

    @Test func nothingRingsBeforeWakingOrAfterWindingDown() async throws {
        let phone = try Phone()
        phone.now = phone.at(5)
        #expect(await phone.read(phone.question()) == phone.at(7))
        phone.now = phone.at(22.9)
        #expect(await phone.read(phone.question("late")) == nil)
        phone.now = phone.at(23.5)
        #expect(await phone.read(phone.question("later")) == nil)
        #expect(phone.pending == nil)
    }

    @Test func anEventAddedLaterMovesTheReservation() async throws {
        let phone = try Phone()
        await phone.read(phone.question())
        phone.events = [BusyInterval(start: phone.at(10), end: phone.at(12), title: "面談")]
        #expect(await phone.read(phone.question()) == phone.at(12.25))
    }

    @Test func focusHoldsTheNoticeUntilItEnds() async throws {
        let phone = try Phone(scene: .usual)
        await phone.store.load()
        await phone.read(phone.question())
        #expect(phone.pending != nil)
        let task = try #require(phone.store.openTasks.first), action = try #require(task.actions.first { !$0.done })
        phone.store.startFocus(on: task.id, nodeID: action.id, now: phone.now)
        #expect(phone.store.focus != nil)
        #expect(await phone.read(phone.question()) == nil)
        phone.store.handleFocus(.stop, at: phone.now)
        await phone.store.focusTracker.flush()?.value
        #expect(await phone.read(phone.question()) != nil)
    }

    @Test func startingFocusCancelsWithoutReadingThePlanAgain() async throws {
        let phone = try Phone(scene: .usual)
        await phone.store.load()
        await phone.read(phone.question())
        let task = try #require(phone.store.openTasks.first), action = try #require(task.actions.first { !$0.done })
        phone.store.startFocus(on: task.id, nodeID: action.id, now: phone.now)
        for _ in 0..<100 where phone.pending != nil { await Task.yield() }
        #expect(phone.pending == nil)
        phone.store.handleFocus(.stop, at: phone.now)
        await phone.store.focusTracker.flush()?.value
    }

    @Test func twoIgnoredNoticesKeepTheRestOfTheWeekQuiet() async throws {
        let phone = try Phone()
        var days: [Int] = []
        for day in 0..<10 {
            phone.now = try #require(Timestamp.parse("2026-12-14T10:00:00+09:00")).addingTimeInterval(Double(day) * 86_400)
            if await phone.read(phone.question()) != nil { days.append(day) }
            phone.now = phone.at(12)
            await phone.read(phone.question())
        }
        #expect(days == [0, 1, 8])
    }

    @Test func respondingToANoticeResetsTheCount() async throws {
        let phone = try Phone()
        for day in 0..<7 {
            phone.now = try #require(Timestamp.parse("2026-12-14T10:00:00+09:00")).addingTimeInterval(Double(day) * 86_400)
            let question = phone.question("q\(day)")
            #expect(await phone.read(question) != nil)
            let request = try #require(phone.pending)
            phone.now = phone.at(12)
            switch day {
            case 1: phone.store.openQuestion(from: request)
            case 3: await phone.store.answer(question, with: question.options[0])
            case 5: phone.store.questionNotices.respond(to: "q4", now: phone.now)
            default: break
            }
        }
    }

    @Test func aQuestionThatClosesFirstIsNeverAnnounced() async throws {
        let phone = try Phone()
        #expect(await phone.read(phone.question(expiresAt: phone.at(10.1))) == nil)
        phone.events = [BusyInterval(start: phone.at(9), end: phone.at(12), title: "講義")]
        #expect(await phone.read(phone.question(expiresAt: phone.at(12))) == nil)
        #expect(phone.requests == 0)
    }

    @Test func aNoticeDisappearsWhenItsQuestionClosesOrGoesAway() async throws {
        let phone = try Phone()
        let question = phone.question(expiresAt: phone.at(12))
        await phone.read(question)
        #expect(phone.pending != nil && phone.store.question == question)
        phone.now = phone.at(12)
        let removals = phone.deliveredRemovals
        await phone.store.updateQuestionNotice()
        #expect(phone.store.question == nil && phone.deliveredRemovals == removals + 1)

        let other = try Phone()
        await other.read(other.question())
        #expect(await other.read(nil) == nil)
        #expect(other.pending == nil)
        #expect(await other.read(other.question("q2")) != nil)
    }

    @Test func answeringCancelsTheNotice() async throws {
        let phone = try Phone(scene: .norecord)
        await phone.store.load()
        let question = try #require(phone.store.question)
        #expect(question.contact && phone.pending != nil)
        await phone.store.answer(question, with: try #require(question.options.first))
        #expect(phone.store.question == nil && phone.pending == nil)
    }

    @Test func withoutPermissionNothingIsReservedOrCounted() async throws {
        let phone = try Phone()
        phone.allowed = false
        #expect(await phone.read(phone.question()) == nil)
        phone.now = phone.at(11)
        phone.allowed = true
        #expect(await phone.read(phone.question()) != nil)
    }

    @Test func signingOutCancelsTheReservation() async throws {
        let phone = try Phone()
        await phone.read(phone.question())
        phone.store.schedulingStopped = true
        for _ in 0..<100 where phone.pending != nil { await Task.yield() }
        #expect(phone.pending == nil)
        await phone.store.updateQuestionNotice()
        #expect(phone.pending == nil)
    }

    @Test func theRecordSurvivesARelaunchAndCanBeErased() async throws {
        let name = UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let phone = try Phone(), owner = UUID()
        let hours = QuestionHours(awake: phone.at(7)..<phone.at(23))
        func launch() -> QuestionNotices {
            let notices = QuestionNotices(owner: owner, defaults: defaults)
            phone.record(notices)
            return notices
        }
        await launch().update(phone.question(), task: nil, hours: hours, now: phone.at(10))
        let sent = phone.requests
        await launch().update(phone.question(), task: nil, hours: hours, now: phone.at(12))
        #expect(sent == 1 && phone.requests == sent)
        let last = launch()
        await last.erase()
        await last.update(phone.question(), task: nil, hours: hours, now: phone.at(12))
        #expect(phone.requests == sent + 1)
    }

    @Test func theNoticeNamesOnlyTheTaskAndNeverTheQuestionItself() async throws {
        let phone = try Phone(scene: .usual)
        await phone.store.load()
        let task = try #require(phone.store.openTasks.first)
        let secret = "「通院」は毎週ある？"
        let topics: [DayDecision.Question.Topic?] = [.shortage, .task, .context, .evening, nil]
        for (index, topic) in topics.enumerated() {
            phone.now = phone.at(24 + 10)
            let id = "q\(index)"
            await phone.store.questionNotices.erase()
            await phone.read(phone.question(id, topic: topic, task: task.id, text: secret))
            let content = try #require(phone.pending?.content)
            let words = content.title + content.body
            #expect(!words.contains("通院") && words.contains("30秒"))
            #expect(content.title.contains(task.title) == (topic == .shortage || topic == .task))
            #expect(content.userInfo.values.allSatisfy { $0 as? String == id })
        }
    }

    @Test(arguments: [AppTab.tasks, .condition, .call])
    func openingTheNoticeShowsHomeConfirmations(from tab: AppTab) async throws {
        let phone = try Phone()
        await phone.read(phone.question())
        let request = try #require(phone.pending)
        phone.now = phone.at(11)
        phone.store.tab = tab
        phone.store.showsSettings = true
        phone.store.openQuestion(from: request)
        #expect(phone.store.tab == .home && !phone.store.showsSettings)
        #expect(phone.store.showsConfirmations)
        #expect(phone.store.confirmations.question?.id == "q1")

        let other = try Phone()
        other.store.tab = tab
        let foreign = UNNotificationRequest(identifier: "question-" + UUID().uuidString, content: request.content, trigger: nil)
        other.store.openQuestion(from: foreign)
        #expect(other.store.tab == tab && !other.store.showsConfirmations)
    }
}
