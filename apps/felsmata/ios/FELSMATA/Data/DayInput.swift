import Foundation

struct DayInput: Encodable {
    struct Event: Encodable {
        let start: Date
        let end: Date
        let noTaskOnly: Bool?
        let title: String?

        init(_ event: BusyInterval, callTitleWindow: Range<Date>?) {
            start = event.start
            end = event.end
            noTaskOnly = event.noTaskOnly
            let includeTitle = event.noTaskOnly != true && event.start < event.end
                && callTitleWindow?.overlaps(event.start..<event.end) == true
            title = includeTitle ? event.title.clipped(toUTF16: 80) : nil
        }
    }

    struct Meals: Encodable {
        let breakfast: Int?
        let lunch: Int?
        let dinner: Int?

        init?(_ routine: LifeRoutine) {
            guard routine.breakfast != nil || routine.lunch != nil || routine.dinner != nil else { return nil }
            breakfast = routine.breakfast
            lunch = routine.lunch
            dinner = routine.dinner
        }
    }

    let now: Date
    let events: [Event]
    let offerRest: Bool?
    let meals: Meals?
    let prepMinutes: Int?
    var easeToday: Bool?
    var future: FutureInput?

    init(now: Date, events: [BusyInterval], offerRest: Bool = false, routine: LifeRoutine = LifeRoutine(),
         callTitleWindow: Range<Date>? = nil) {
        self.now = now
        self.events = events.map { Event($0, callTitleWindow: callTitleWindow) }
        self.offerRest = offerRest ? true : nil
        meals = Meals(routine)
        prepMinutes = routine.prepMinutes
    }
}

/// 数日先の空き。題名は入れない。
struct FutureInput: Encodable, Equatable {
    var through: String
    var busy: [FutureBusyInterval]
}
