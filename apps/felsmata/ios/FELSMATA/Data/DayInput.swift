import Foundation

struct DayInput: Encodable {
    enum Route {
        case today, call, question

        var acceptsCapacity: Bool {
            switch self {
            case .today, .call: true
            case .question: false
            }
        }
    }

    struct Event: Encodable {
        let start: Date
        let end: Date
        let noTaskOnly: Bool?
        let place: PlaceTag?

        init(_ event: BusyInterval, placeWindow: Range<Date>?) {
            start = event.start
            end = event.end
            noTaskOnly = event.noTaskOnly
            let sharePlace = event.noTaskOnly != true && event.start < event.end
                && placeWindow?.overlaps(event.start..<event.end) == true
            place = sharePlace ? event.place.map { PlaceTag(kind: $0.label.kind) } : nil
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
    let places: [PlanningPlaces.Stay]?
    let offerRest: Bool?
    let meals: Meals?
    let prepMinutes: Int?
    var future: FutureInput?
    var rest: RestLevel?
    var omitCondition: Bool?
    var easeForNow: Bool?
    var dayStart: Date?
    var tiredAt: Date?
    var lighterUntil: Date?
    var declined: [DayReplies.Declined]?
    var capacity: CapacitySignals?

    init(now: Date, events: [BusyInterval], offerRest: Bool = false, routine: LifeRoutine = LifeRoutine(),
         planningPlaces: PlanningPlaces? = nil) {
        self.now = now
        self.events = events.map { Event($0, placeWindow: planningPlaces?.calendarWindow) }
        places = planningPlaces.flatMap { $0.stays.isEmpty ? nil : $0.stays }
        self.offerRest = offerRest ? true : nil
        meals = Meals(routine)
        prepMinutes = routine.prepMinutes
    }
}

/// 確認できた最終日と、それまでの予定の時間帯。題名は入れない。
struct FutureInput: Encodable, Equatable {
    var through: String
    var busy: [FutureBusyInterval]
    var calendarChecked: Bool?
}
