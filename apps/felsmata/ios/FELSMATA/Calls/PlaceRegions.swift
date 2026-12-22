import CoreLocation
import Observation
import UIKit

struct PlaceCrossing: Equatable {
    static let prefix = "call-place-"
    let id: UUID
    let entered: Bool
    let at: Date
    let stateCheck: Bool

    var suggestion: PlaceSuggestion.Trigger? { stateCheck ? nil : (entered ? .arrived : .left) }

    init?(identifier: String, entered: Bool, at: Date = .now, stateCheck: Bool = false) {
        guard identifier.hasPrefix(Self.prefix),
              let id = UUID(uuidString: String(identifier.dropFirst(Self.prefix.count))) else { return nil }
        self.id = id
        self.entered = entered
        self.at = at
        self.stateCheck = stateCheck
    }
}

extension SavedPlace {
    var regionID: String { PlaceCrossing.prefix + id.uuidString }
}

struct RegionChanges {
    var stop: [CLRegion]
    var start: [CLCircularRegion]

    init(current: Set<CLRegion>, places: [SavedPlace], authorized: Bool, preferred: Set<UUID> = []) {
        let owned = current.filter { $0.identifier.hasPrefix(PlaceCrossing.prefix) }
        let available = max(0, SavedPlace.limit - (current.count - owned.count))
        func priority(_ place: SavedPlace) -> Int {
            preferred.contains(place.id) ? 0 : place.label == .home ? 1 : 2
        }
        let wanted = places.sorted { priority($0) < priority($1) }.prefix(authorized ? available : 0)
        let identifiers = Set(wanted.map(\.regionID))
        stop = owned.filter { !identifiers.contains($0.identifier) }
        let registered = Set(owned.map(\.identifier))
        start = wanted.filter { !registered.contains($0.regionID) }.map { place in
            let region = CLCircularRegion(center: place.center.coordinate, radius: SavedPlace.radius, identifier: place.regionID)
            region.notifyOnEntry = true
            region.notifyOnExit = true
            return region
        }
    }
}

@MainActor @Observable
final class PlaceVisits {
    private(set) var last: PlaceCrossing?

    func clear() { last = nil }

    func reading(point: CLLocation?, places: [SavedPlace]) -> PlaceReading? {
        if let last, last.entered, let place = places.first(where: { $0.id == last.id }) {
            return PlaceReading(label: place.label, measuredAt: last.at, untilExit: true, name: place.name)
        }
        guard let point, point.timestamp > (last?.at ?? .distantPast),
              let place = SavedPlace.nearest(to: point, in: places) else { return nil }
        return PlaceReading(label: place.label, measuredAt: point.timestamp, name: place.name)
    }

    func accept(_ change: PlaceCrossing, authorized: Bool, places: [SavedPlace]) -> Bool {
        guard authorized, places.contains(where: { $0.id == change.id }),
              change.at >= (last?.at ?? .distantPast) else { return false }
        if let last, last.id == change.id, last.entered == change.entered,
           !last.stateCheck || change.stateCheck { return false }
        if !change.entered, let last, last.entered, last.id != change.id { return false }
        last = change
        return true
    }
}

@MainActor
final class RegionWake {
    private var background: UIBackgroundTaskIdentifier = .invalid
    private var task: Task<Void, Never>?

    func run(_ change: PlaceCrossing, storeWhenReady: @escaping BackgroundSync.StoreProvider) {
        background = UIApplication.shared.beginBackgroundTask(withName: "PlaceCrossing") { [weak self] in
            self?.finish()
        }
        task = Task {
            defer { finish() }
            guard !Task.isCancelled else { return }
            _ = await BackgroundSync.run(now: change.at, suggestion: change.suggestion, storeWhenReady: storeWhenReady)
        }
    }

    private func finish() {
        task?.cancel()
        task = nil
        guard background != .invalid else { return }
        UIApplication.shared.endBackgroundTask(background)
        background = .invalid
    }
}
