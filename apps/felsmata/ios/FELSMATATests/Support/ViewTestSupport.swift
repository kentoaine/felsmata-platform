import SwiftUI
import Testing
import XCTest

@MainActor
func mounted<Content: View>(_ view: Content, height: CGFloat? = nil) throws -> (UIWindow, UIViewController) {
    let host = UIHostingController(rootView: view)
    host.safeAreaRegions = []
    let scene = try #require(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
    let window = UIWindow(windowScene: scene)
    if let height {
        host.view.frame = CGRect(x: 0, y: 0, width: 375, height: height)
        window.addSubview(host.view)
    } else {
        window.rootViewController = host
    }
    window.isHidden = false
    host.view.layoutIfNeeded()
    return (window, host)
}

@MainActor
func accessibilityElements(in view: UIView) -> [NSObject] {
    (view.accessibilityElements as? [NSObject] ?? []).filter(\.isAccessibilityElement)
}

@MainActor
func subview<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
    if let match = view as? T { return match }
    return view.subviews.lazy.compactMap { subview(type, in: $0) }.first
}

@MainActor
func waitUntil(_ description: Comment? = nil, _ condition: @escaping () -> Bool) async throws {
    let ready = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in condition() }, object: nil)
    let result = await XCTWaiter.fulfillment(of: [ready], timeout: 5)
    try #require(result == .completed, description)
}

@MainActor
func descendantAccessibilityElements(in view: UIView) -> [NSObject] {
    var seen = Set<ObjectIdentifier>()
    func visibleElements(in item: NSObject) -> [NSObject] {
        guard seen.insert(ObjectIdentifier(item)).inserted else { return [] }
        if item.isAccessibilityElement { return [item] }
        let children = item.accessibilityElements as? [NSObject] ?? []
        let views = (item as? UIView)?.subviews ?? []
        return (children + views).flatMap { visibleElements(in: $0) }
    }
    return visibleElements(in: view)
}
