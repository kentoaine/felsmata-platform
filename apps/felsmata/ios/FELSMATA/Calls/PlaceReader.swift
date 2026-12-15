import CoreLocation
import Foundation
import GRDB
import Observation

enum PlaceLabel: String, Codable, CaseIterable {
    case home = "自宅", work = "学校・職場", away = "出先"

    var symbol: String {
        switch self {
        case .home: "house"
        case .work: "building.2"
        case .away: "figure.walk"
        }
    }
}

struct PlaceReading: Equatable {
    static let validAge: ClosedRange<TimeInterval> = 0...1800
    let label: PlaceLabel
    let measuredAt: Date

    func current(at date: Date) -> PlaceLabel? {
        Self.validAge.contains(date.timeIntervalSince(measuredAt)) ? label : nil
    }
}

struct SavedPlace: Codable, FetchableRecord, PersistableRecord, Equatable {
    enum Failure: Error { case full, unavailable }
    static let radius: CLLocationDistance = 150
    static let limit = 20
    var id = UUID()
    let latitude: Double
    let longitude: Double
    var label: PlaceLabel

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

    func labelPlace(_ point: CLLocation, as label: PlaceLabel, now: Date = .now) throws {
        guard PlaceReader.usable(point, now: now) else { throw SavedPlace.Failure.unavailable }
        try queue.write { db in
            let places = try SavedPlace.fetchAll(db)
            if var place = SavedPlace.nearest(to: point, in: places) {
                place.label = label
                try place.update(db)
            } else {
                guard places.count < SavedPlace.limit else { throw SavedPlace.Failure.full }
                try SavedPlace(latitude: point.coordinate.latitude, longitude: point.coordinate.longitude, label: label).insert(db)
            }
        }
    }

    func removePlaces() throws {
        try queue.write { db in
            try SavedPlace.deleteAll(db)
            try CallOutcome.updateAll(db, Column("place").set(to: nil))
        }
    }
}

@MainActor @Observable
final class PlaceReader: NSObject, @preconcurrency CLLocationManagerDelegate {
    static let shared = PlaceReader()
    private let manager = CLLocationManager()
    private weak var store: Store?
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
        guard isEnabled, let point, let place = SavedPlace.nearest(to: point, in: places) else { return nil }
        return PlaceReading(label: place.label, measuredAt: point.timestamp)
    }

    var isEnabled: Bool { authorization == .authorizedWhenInUse || authorization == .authorizedAlways }

    func attach(_ store: Store?) {
        self.store = store
        point = nil
        places = []
        reload()
        refresh()
    }

    func reload() {
        do {
            places = try store?.database.savedPlaces() ?? []
            failed = false
        } catch {
            places = []
            failed = true
        }
        reschedule()
    }

    func enable() { manager.requestWhenInUseAuthorization() }

    func refresh() {
        authorization = manager.authorizationStatus
        if isEnabled, store != nil { manager.requestLocation() }
        else if point != nil {
            point = nil
            reschedule()
        }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) { refresh() }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard isEnabled, store != nil else { return }
        point = locations.last(where: { Self.usable($0, now: .now) })
        reschedule()
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        point = nil
        reschedule()
    }

    private func reschedule() {
        guard let store, store.profile != nil else { return }
        Task { await store.scheduleCalls(now: .now) }
    }
}
