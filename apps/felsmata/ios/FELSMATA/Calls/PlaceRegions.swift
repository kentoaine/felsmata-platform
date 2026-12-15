import CoreLocation
import Observation
import UIKit

struct PlaceCrossing: Equatable {
    static let prefix = "call-place-"
    let id: UUID
    let entered: Bool
    let at: Date

    init?(identifier: String, entered: Bool, at: Date = .now) {
        guard identifier.hasPrefix(Self.prefix),
              let id = UUID(uuidString: String(identifier.dropFirst(Self.prefix.count))) else { return nil }
        self.id = id
        self.entered = entered
        self.at = at
    }
}

extension SavedPlace {
    var regionID: String { PlaceCrossing.prefix + id.uuidString }
}

struct RegionChanges {
    var stop: [CLRegion]
    var start: [CLCircularRegion]

    init(current: Set<CLRegion>, places: [SavedPlace], authorized: Bool) {
        let owned = current.filter { $0.identifier.hasPrefix(PlaceCrossing.prefix) }
        let available = max(0, SavedPlace.limit - (current.count - owned.count))
        let wanted = places.prefix(authorized ? available : 0)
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
        if let point, point.timestamp > (last?.at ?? .distantPast) {
            guard let place = SavedPlace.nearest(to: point, in: places) else { return nil }
            return PlaceReading(label: place.label, measuredAt: point.timestamp)
        }
        guard let last, last.entered, let place = places.first(where: { $0.id == last.id }) else { return nil }
        return PlaceReading(label: place.label, measuredAt: last.at)
    }

    func receive(_ change: PlaceCrossing, authorized: Bool, places: [SavedPlace], store: Store) async {
        guard authorized, places.contains(where: { $0.id == change.id }),
              change.at >= (last?.at ?? .distantPast) else { return }
        if !change.entered, let last, last.entered, last.id != change.id { return }
        last = change
        do {
            if store.profile == nil {
                let me: MeResponse = try await store.api.get("/v1/me")
                try Task.checkCancellation()
                if store.profile == nil {
                    store.lifeBlocks = try store.database.lifeBlocks()
                    store.profile = me.profile
                }
            }
            guard last == change, !Task.isCancelled else { return }
            await store.scheduleCalls(now: change.at)
        } catch {
            Store.logger.error("region_profile_unavailable")
        }
    }
}

@MainActor
final class RegionWake {
    private var background: UIBackgroundTaskIdentifier = .invalid
    private var task: Task<Void, Never>?

    func run(_ operation: @escaping @MainActor () async -> Void) {
        background = UIApplication.shared.beginBackgroundTask(withName: "PlaceCrossing") { [weak self] in
            self?.finish()
        }
        task = Task {
            defer { finish() }
            guard !Task.isCancelled else { return }
            await operation()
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
