import Foundation

struct DayInput: Encodable {
    struct Event: Encodable {
        let start: Date
        let end: Date
        let noTaskOnly: Bool?
        let title: String?
        let place: PlaceTag?

        init(_ event: BusyInterval, callTitleWindow: Range<Date>?, placeWindow: Range<Date>? = nil) {
            start = event.start
            end = event.end
            noTaskOnly = event.noTaskOnly
            func inWindow(_ window: Range<Date>?) -> Bool {
                event.noTaskOnly != true && event.start < event.end && window?.overlaps(event.start..<event.end) == true
            }
            title = inWindow(callTitleWindow) ? event.title.clipped(toUTF16: 80) : nil
            place = inWindow(placeWindow) ? event.place.map { PlaceTag(kind: $0.label.kind) } : nil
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
    var dayStart: Date?
    var tiredAt: Date?
    var lighterUntil: Date?
    var declined: [DayReplies.Declined]?

    init(now: Date, events: [BusyInterval], offerRest: Bool = false, routine: LifeRoutine = LifeRoutine(),
         callTitleWindow: Range<Date>? = nil, planningPlaces: PlanningPlaces? = nil) {
        self.now = now
        self.events = events.map { Event($0, callTitleWindow: callTitleWindow, placeWindow: planningPlaces?.calendarWindow) }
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
}
