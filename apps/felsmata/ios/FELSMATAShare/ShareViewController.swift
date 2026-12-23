import SwiftUI
import UniformTypeIdentifiers

/// 共有された文章と URL を受け箱に置いて閉じる。通信はしない。
final class ShareViewController: UIViewController {
    override func viewDidLoad() {
        super.viewDidLoad()
        overrideUserInterfaceStyle = .dark
        Task {
            let saved = await receive()
            show(saved: saved)
            guard saved, !UIAccessibility.isVoiceOverRunning else { return }
            try? await Task.sleep(for: .seconds(1.2))
            close()
        }
    }

    private func receive() async -> Bool {
        var parts: [String] = []
        for case let item as NSExtensionItem in extensionContext?.inputItems ?? [] {
            if let text = item.attributedContentText?.string { parts.append(text) }
            for provider in item.attachments ?? [] {
                if let text: String = await provider.value() { parts.append(text) }
                if let url: URL = await provider.value(), !url.isFileURL { parts.append(url.absoluteString) }
            }
        }
        guard let entry = SharedInbox.Entry(parts: parts), let inbox = SharedInbox.standard else { return false }
        do {
            try inbox.add(entry)
            return true
        } catch {
            return false
        }
    }

    private func show(saved: Bool) {
        let host = UIHostingController(rootView: ShareResult(saved: saved) { [weak self] in self?.close() })
        addChild(host)
        host.view.frame = view.bounds
        host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        view.addSubview(host.view)
        host.didMove(toParent: self)
        UIAccessibility.post(notification: .screenChanged, argument: host.view)
    }

    private func close() {
        extensionContext?.completeRequest(returningItems: nil)
    }
}

private extension NSItemProvider {
    func value<Value: _ObjectiveCBridgeable>() async -> Value? where Value._ObjectiveCType: NSItemProviderReading {
        guard canLoadObject(ofClass: Value.self) else { return nil }
        return await withCheckedContinuation { continuation in
            _ = loadObject(ofClass: Value.self) { value, _ in continuation.resume(returning: value) }
        }
    }
}

private struct ShareResult: View {
    let saved: Bool
    let close: () -> Void

    var body: some View {
        VStack(spacing: 16) {
            Image(systemName: saved ? "tray.and.arrow.down.fill" : "exclamationmark.triangle")
                .font(.largeTitle)
                .foregroundStyle(saved ? Theme.action : Theme.text2)
                .accessibilityHidden(true)
            Text(saved ? "受け取りました" : "文章を受け取れませんでした").font(.title3.bold())
            if saved {
                Text("アプリを開いて「取り込む」を押すと送ります").font(.subheadline).foregroundStyle(Theme.text2)
            }
            Button("閉じる", action: close).font(.headline).foregroundStyle(Theme.action).frame(minWidth: 44, minHeight: 44)
        }
        .multilineTextAlignment(.center)
        .padding(20)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
    }
}
