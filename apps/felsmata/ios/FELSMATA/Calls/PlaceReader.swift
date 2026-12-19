import CoreLocation
import Foundation
import GRDB
import Observation

enum PlaceLabel: String, Codable, CaseIterable {
    case home = "自宅", work = "学校・職場", away = "出先", other = "その他"

    var kind: PlaceKind {
        switch self {
        case .home: .home
        case .work: .work
        case .away: .away
        case .other: .other
        }
    }

    var scheduleLabel: String { self == .other ? PlaceKind.away.rawValue : kind.rawValue }

    var symbol: String {
        switch self {
        case .home: "house"
        case .work: "building.2"
        case .away: "figure.walk"
        case .other: "mappin.and.ellipse"
        }
    }
}

struct PlaceReading: Equatable {
    static let validAge: ClosedRange<TimeInterval> = 0...1800
    let label: PlaceLabel
    let measuredAt: Date
    var untilExit = false
    var name: String?

    func current(at date: Date) -> PlaceLabel? {
        guard date >= measuredAt else { return nil }
        return untilExit || Self.validAge.contains(date.timeIntervalSince(measuredAt)) ? label : nil
    }
}

struct SavedPlace: Codable, FetchableRecord, PersistableRecord, Equatable {
    enum Failure: Error { case full, unavailable }
    static let radius: CLLocationDistance = 150
    static let limit = 20
    static let nameLimit = 20
    var id = UUID()
    let latitude: Double
    let longitude: Double
    var label: PlaceLabel
    var name: String?

    static func cleanedName(_ name: String?) -> String? {
        guard let text = name?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return nil }
        return String(text.prefix(nameLimit)).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    var center: CLLocation { CLLocation(latitude: latitude, longitude: longitude) }

    static func nearest(to point: CLLocation, in places: [SavedPlace]) -> SavedPlace? {
        let closest = places.min { $0.center.distance(from: point) < $1.center.distance(from: point) }
        guard let closest, closest.center.distance(from: point) <= radius else { return nil }
        return closest
    }
}

extension LocalDatabase {
    func savedPlaces() throws -> [SavedPlace] {
        try queue.read { db in try SavedPlace.fetchAll(db) }
    }

    func labelPlace(_ point: CLLocation, as label: PlaceLabel, name: String? = nil, now: Date = .now) throws {
        guard PlaceReader.usable(point, now: now) else { throw SavedPlace.Failure.unavailable }
        let name = SavedPlace.cleanedName(name)
        try queue.write { db in
            let places = try SavedPlace.fetchAll(db)
            if var place = SavedPlace.nearest(to: point, in: places) {
                place.label = label
                place.name = name
                try place.update(db)
            } else {
                guard places.count < SavedPlace.limit else { throw SavedPlace.Failure.full }
                try SavedPlace(latitude: point.coordinate.latitude, longitude: point.coordinate.longitude,
                               label: label, name: name).insert(db)
            }
        }
    }

    func removePlaces() throws {
        try queue.write { db in
            try SavedPlace.deleteAll(db)
            try CallOutcome.updateAll(db, Column("place").set(to: nil))
            try LifeBlock.updateAll(db, Column("place").set(to: nil))
        }
    }
}

@MainActor @Observable
final class PlaceReader: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let shared = PlaceReader()
    private let manager = CLLocationManager()
    private weak var store: Store?
    @ObservationIgnored var storeWhenReady: BackgroundSync.StoreProvider = { nil }
    private let visits = PlaceVisits()
    @ObservationIgnored private var activationPending = false
    private(set) var regionFailure = false
    private(set) var canMonitor = false
    private(set) var places: [SavedPlace] = []
    private(set) var point: CLLocation?
    private(set) var authorization: CLAuthorizationStatus = .notDetermined
    private(set) var failed = false

    override private init() {
        super.init()
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
        manager.delegate = self
    }

    nonisolated static func usable(_ point: CLLocation, now: Date) -> Bool {
        CLLocationCoordinate2DIsValid(point.coordinate) && (0...SavedPlace.radius).contains(point.horizontalAccuracy)
            && PlaceReading.validAge.contains(now.timeIntervalSince(point.timestamp))
    }

    var currentPlace: PlaceReading? {
        guard hasPermission else { return nil }
        return visits.reading(point: point, places: places)
    }

    var isEnabled: Bool { authorization == .authorizedWhenInUse || authorization == .authorizedAlways }
    var hasPermission: Bool { isEnabled && manager.authorizationStatus == authorization }

    func attach(_ store: Store?) {
        activationPending = false
        self.store = store
        visits.clear()
        point = nil
        places = []
        readPermission()
        reload()
        if canMonitor, store != nil {
            for region in manager.monitoredRegions where places.contains(where: { $0.regionID == region.identifier }) {
                manager.requestState(for: region)
            }
        }
        if isEnabled, store != nil { manager.requestLocation() }
    }

    func reload() {
        do {
            places = try store?.database.savedPlaces() ?? []
            failed = false
        } catch {
            places = []
            failed = true
        }
        if let last = visits.last, !places.contains(where: { $0.id == last.id }) { visits.clear() }
        syncRegions()
        reschedule()
    }

    func enable() { manager.requestWhenInUseAuthorization() }

    func enableAlways() {
        guard authorization == .authorizedWhenInUse else { return }
        manager.requestAlwaysAuthorization()
    }

    private func readPermission() {
        authorization = manager.authorizationStatus
        canMonitor = authorization == .authorizedAlways && manager.accuracyAuthorization == .fullAccuracy
            && CLLocationManager.isMonitoringAvailable(for: CLCircularRegion.self)
    }

    func refresh(onActivation: Bool = false) {
        readPermission()
        guard store != nil else { return }
        if !hasPermission {
            activationPending = false
            store?.stopSharingPlaces()
        } else if onActivation {
            activationPending = true
        }
        syncRegions()
        if !canMonitor, visits.last != nil {
            visits.clear()
            reschedule()
        }
        if isEnabled {
            if canMonitor, currentPlace?.untilExit == true { finishActivation() }
            manager.requestLocation()
        }
        else if point != nil {
            point = nil
            reschedule()
        }
    }

    private func finishActivation() {
        guard activationPending, let store else { return }
        activationPending = false
        let whenInUse = authorization == .authorizedWhenInUse
        Task { await store.suggestOnActivation(whenInUse: whenInUse) }
    }

    private func syncRegions() {
        let changes = RegionChanges(current: manager.monitoredRegions, places: places, authorized: canMonitor && store != nil,
                                    preferred: store?.plannedPlaceIDs ?? [])
        if !canMonitor || places.isEmpty || !changes.start.isEmpty { regionFailure = false }
        for region in changes.stop { manager.stopMonitoring(for: region) }
        for region in changes.start { manager.startMonitoring(for: region) }
    }

    func calendarChanged(in store: Store) {
        if store === self.store, canMonitor { syncRegions() }
    }

    func locationManager(_ manager: CLLocationManager, monitoringDidFailFor region: CLRegion?, withError error: Error) {
        guard region?.identifier.hasPrefix(PlaceCrossing.prefix) != false else { return }
        regionFailure = true
        if let last = visits.last, region == nil || region?.identifier == PlaceCrossing.prefix + last.id.uuidString {
            visits.clear()
            reschedule()
        }
    }

    func locationManager(_ manager: CLLocationManager, didStartMonitoringFor region: CLRegion) {
        if canMonitor, places.contains(where: { $0.regionID == region.identifier }) {
            manager.requestState(for: region)
        }
    }

    func locationManager(_ manager: CLLocationManager, didDetermineState state: CLRegionState, for region: CLRegion) {
        if state == .inside, visits.last == nil { crossed(region, entered: true, stateCheck: true) }
    }

    func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) { crossed(region, entered: true) }
    func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) { crossed(region, entered: false) }

    private func crossed(_ region: CLRegion, entered: Bool, stateCheck: Bool = false) {
        guard let change = PlaceCrossing(identifier: region.identifier, entered: entered, stateCheck: stateCheck) else { return }
        RegionWake().run(change) { [weak self] in
            guard let self, let store = await self.storeWhenReady(), store === self.store, !Task.isCancelled,
                  self.visits.accept(change, authorized: self.canMonitor, places: self.places) else { return nil }
            return store
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { refresh() }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard isEnabled, let store else { return }
        let now = Date.now
        let previous = currentPlace?.current(at: now)
        point = locations.last(where: { Self.usable($0, now: now) })
        finishActivation()
        if store.isLoaded, store.canSharePlace, previous != currentPlace?.current(at: now) { store.refreshPlaces() }
        reschedule()
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        point = nil
        finishActivation()
        reschedule()
    }

    private func reschedule() {
        guard let store, store.profile != nil else { return }
        Task { await store.scheduleCalls(now: .now) }
    }
}
