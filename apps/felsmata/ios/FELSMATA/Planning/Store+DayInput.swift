import Foundation

extension CallKind {
    var memoryQuery: String {
        switch self {
        case .morning: "朝の準備と優先順位"
        case .evening: "振り返りと明日への持ち越し"
        case .checkin: "空き時間にできる作業"
        case .nudge: "作業の始め方と最初の行動"
        case .manual: "予定の組み方と作業の好み"
        case .intake: "進めている用件と締切"
        }
    }
}

/// 計画と通話の開始に送る「今日の入力」を端末の状態から組み立てる。
extension Store {
    var openTasks: [TaskItem] {
        let order = plan?.blocks.compactMap(\.taskId) ?? []
        return tasks.filter { !$0.isDone }.sorted { left, right in
            (order.firstIndex(of: left.id) ?? .max) < (order.firstIndex(of: right.id) ?? .max)
        }
    }

    var nextEvent: BusyInterval? { Timeline.nextEvent(in: events, now: .now) }

    var canSharePlace: Bool {
        !schedulingStopped && profile?.allowsAdditionalAI == true && sources.locationAvailable()
    }

    func sharedPlace(at now: Date) -> PlaceTag? {
        guard canSharePlace, let label = sources.currentPlace()?.current(at: now) else { return nil }
        return PlaceTag(kind: label.kind)
    }

    var plannedPlaceIDs: Set<UUID> {
        guard sources.calendarAvailable(), let window = LifeBlockSchedule.planWindow(now: .now) else { return [] }
        return Set(events.compactMap { event in
            guard event.start < window.upperBound, event.end > window.lowerBound else { return nil }
            return event.place?.savedID
        })
    }

    static func offerRest(_ metrics: [DailyMetrics], now: Date) -> Bool {
        let day = Timestamp.planDay(now)
        guard let row = metrics.last(where: { $0.day == day }), let start = row.sleepStart, let end = row.sleepEnd,
              Timestamp.day(end, calendar: Timestamp.planCalendar) == day, start < end, end <= now,
              now.timeIntervalSince(end) <= 86_400, end.timeIntervalSince(start) <= 86_400 else { return false }
        let duration = end.timeIntervalSince(start) / 60
        let asleep = row.sleepMinutes?.rounded(.down) ?? duration
        guard (0...duration.rounded()).contains(asleep) else { return false }
        return (Self.sleepNeedMinutes - asleep).rounded() >= 60
    }

    /// 計画に渡す休みの区分。「元気」は本人の言葉を優先し、抑える日の印は区分に畳む。
    func sharedRest(at now: Date) -> RestLevel {
        if replies.feeling(at: now) == .good { return .usual }
        return RestLevel.judge(metrics: metrics, day: Timestamp.planDay(now))
            .easing(lookahead.day == Timestamp.day(now) && lookahead.easeToday)
    }

    /// 今日の活動の始まり。起きた時刻を30分単位に切り捨てる。
    static func dayStart(_ metrics: [DailyMetrics], now: Date) -> Date? {
        let day = Timestamp.planDay(now)
        guard let end = metrics.last(where: { $0.day == day })?.sleepEnd, end <= now, Timestamp.planDay(end) == day else { return nil }
        return Date(timeIntervalSince1970: (end.timeIntervalSince1970 / 1800).rounded(.down) * 1800)
    }

    func planRequestBody(now: Date, for route: DayInput.Route) -> (input: DayInput, schedule: LifeBlockSchedule.Plan) {
        let available = sources.calendarAvailable()
        let calendarEvents = available ? events : []
        var schedule = LifeBlockSchedule.plan(calendarEvents: calendarEvents, blocks: lifeBlocks, now: now,
                                              readEvents: { [sources] in available ? sources.events($0, $1) : [] })
        let places = canSharePlace ? PlanningPlaces(now: now, reading: sources.currentPlace(), events: calendarEvents,
                                                   blocks: lifeBlocks, calendarAvailable: available) : nil
        schedule.currentPlace = places?.current
        var input = DayInput(now: now, events: schedule.events, offerRest: Self.offerRest(metrics, now: now),
                             routine: lifeRoutine, planningPlaces: places)
        input.rest = sharedRest(at: now)
        let adjustment = recoveryAdjustment(at: now)
        input.omitCondition = adjustment.omit ? true : nil
        input.easeForNow = adjustment.ease ? true : nil
        input.dayStart = Self.dayStart(metrics, now: now)
        input.tiredAt = replies.tiredAt(at: now)
        input.lighterUntil = replies.lighterUntil(at: now)
        if route.acceptsCapacity, CapacitySignals.enabled {
            input.capacity = CapacitySignals(metrics: metrics, now: now, replies: replies.today,
                                             easeSleep: lookahead.day == Timestamp.day(now) && lookahead.easeToday)
        }
        let declined = replies.exclusions(for: tasks, at: now)
        input.declined = declined.isEmpty ? nil : declined
        if lookahead.planDay == Timestamp.planDay(now), let future = lookahead.future {
            if available {
                input.future = future
            } else {
                input.future = FutureBusy.input(calendarEvents: [], blocks: lifeBlocks, now: now)
                input.future?.calendarChecked = false
            }
        }
        return (input, schedule)
    }

    static func memoryTopics(tasks: [TaskItem], planDate: String?, events: [BusyInterval], now: Date) -> [String] {
        guard let window = LifeBlockSchedule.planWindow(now: now) else { return [] }
        let currentPlan = planDate == Timestamp.planDay(now)
        let titles = tasks.filter { task in
            !task.isDone && ((currentPlan && task.isPlannedToday) || task.plannedAt.map(window.contains) == true
                || task.dueAt.map(window.contains) == true)
        }.map(\.title)
        let calendar = events.filter { $0.noTaskOnly != true && $0.start < $0.end }
        return titles + Timeline.events(calendar, in: window).map(\.title)
    }

    /// 着信や通知から開いた直後は、同意と今日の見通しをまだ読んでいない。本文を組む前にそろえる。
    func preparedCallStart(kind: CallKind, invitation: CallInvitation?) async -> CallStartInput {
        do { try await loadProfileIfNeeded() }
        catch { Self.logger.error("call_profile_unavailable") }
        await ensureLookahead(now: .now)
        return callStartInput(kind: kind, invitation: invitation)
    }

    func callStartInput(kind: CallKind, invitation: CallInvitation? = nil, now: Date = .now) -> CallStartInput {
        let (day, schedule) = planRequestBody(now: now, for: .call)
        let topics = Self.memoryTopics(tasks: tasks, planDate: plan?.date, events: sources.calendarAvailable() ? events : [], now: now)
        let memories = (try? memory.search(kind.memoryQuery, topics: topics, now: now)) ?? []
        let calendar = Timestamp.planCalendar
        let taskOnly = Set(lifeBlocks.filter { $0.blocksTasks && !$0.blocksCalls }.map(\.id))
        let spans = schedule.localBlocks.compactMap { span -> String? in
            guard taskOnly.contains(span.blockID), span.end > now else { return nil }
            if case .once = span.schedule { return nil }
            let start = max(span.start, now)
            let minutes = ClockTime.minutes(start, calendar: calendar)
            let next = calendar.isDate(start, inSameDayAs: now) ? "" : "翌"
            let duration = Int((span.end.timeIntervalSince(start) / 60).rounded(.up))
            return "\(next)\(ClockTime.text(minutes: minutes))から\(duration)分"
        }
        let rules = stride(from: 0, to: spans.count, by: 10).map { offset in
            "作業を置かない時間 " + spans.dropFirst(offset).prefix(10).joined(separator: "、")
        }
        let local = (rules + memories).prefix(12).map { $0.clipped(toUTF16: 300) }
        return CallStartInput(kind: kind, day: day, localMemories: local, personalFacts: callFacts,
                              eventTitles: callEventTitles(at: now), invitation: invitation)
    }

    func dayInput(now: Date = .now) -> DayInput {
        planRequestBody(now: now, for: .today).input
    }
}
