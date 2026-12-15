import Foundation

struct DayInput: Encodable {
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
    let events: [FutureBusyInterval]
    let offerRest: Bool?
    let meals: Meals?
    let prepMinutes: Int?
    var easeToday: Bool?
    var future: FutureInput?

    init(now: Date, events: [BusyInterval], offerRest: Bool = false, routine: LifeRoutine = LifeRoutine()) {
        self.now = now
        self.events = events.map { FutureBusyInterval(start: $0.start, end: $0.end, noTaskOnly: $0.noTaskOnly) }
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
