import CoreLocation
import Foundation

/// いまいるおおまかな場所。電話に出やすい場所を端末の中で覚えるためだけに使い、サーバーには送らない。
final class PlaceReader: NSObject, CLLocationManagerDelegate, @unchecked Sendable {
    static let shared = PlaceReader()

    private let manager = CLLocationManager()
    private let lock = NSLock()
    private var place: String?

    override private init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyHundredMeters
    }

    var currentPlace: String? {
        lock.withLock { place }
    }

    var isEnabled: Bool {
        [.authorizedWhenInUse, .authorizedAlways].contains(manager.authorizationStatus)
    }

    func enable() {
        manager.requestWhenInUseAuthorization()
    }

    func refresh() {
        if isEnabled { manager.requestLocation() }
    }

    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        refresh()
    }

    func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let coordinate = locations.last?.coordinate else { return }
        let key = CallTiming.placeKey(latitude: coordinate.latitude, longitude: coordinate.longitude)
        lock.withLock { place = key }
    }

    func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {}
}
