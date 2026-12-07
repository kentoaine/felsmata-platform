import AuthenticationServices
import SwiftUI

struct HealthSettings: View {
    @Environment(Store.self) private var store
    @State private var sources = MetricSources()
    @State private var oura: OuraStatus?
    @State private var connector = OuraConnector()
    @State private var failed = false

    var body: some View {
        SettingsPage(title: "ヘルスケアと Oura") {
            Section {
                Button("ヘルスケアの読み取りを許可する") {
                    Task {
                        try? await HealthReader().requestAccess()
                        await store.refreshDay()
                    }
                }
            } footer: {
                Text("睡眠・心拍変動・安静時心拍・呼吸数を読みます。数値はこのiPhoneの中に置き、サーバーには目安の点数だけを送ります。")
            }
            .listRowBackground(Theme.surface2)
            Section {
                if oura?.connected == true {
                    Button("Oura の接続を解除", role: .destructive) {
                        Task {
                            try? await store.api.delete("/v1/oura")
                            await reload()
                        }
                    }
                } else {
                    Button("Oura をつなぐ") {
                        Task {
                            guard let clientID = oura?.clientId else { return }
                            do {
                                let code = try await connector.authorize(clientID: clientID)
                                try await store.api.send("POST", "/v1/oura/connect", ["code": code, "redirectUri": OuraConnector.redirect])
                                failed = false
                            } catch OuraConnector.Failure.cancelled {
                                failed = false
                            } catch {
                                failed = true
                            }
                            await reload()
                        }
                    }
                    .disabled(oura == nil)
                }
                if failed { Text("つなげませんでした").foregroundStyle(Theme.text3) }
            } header: {
                Text("Oura")
            }
            .listRowBackground(Theme.surface2)
            Section {
                sourcePicker("睡眠", $sources.sleep)
                sourcePicker("心拍変動（HRV）", $sources.hrv)
                sourcePicker("安静時心拍", $sources.restingHeartRate)
            } header: {
                Text("どちらの値を使うか")
            } footer: {
                Text("HRV は機器によって測り方が違うため、途中で切り替えると「ふだん」との比較が数日ずれます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
        .onChange(of: sources) { _, chosen in
            guard chosen != store.profile?.metricSources else { return }
            Task {
                try? await store.update(ProfilePatch(metricSources: chosen))
                await store.refreshDay()
            }
        }
    }

    private func sourcePicker(_ title: String, _ selection: Binding<String>) -> some View {
        Picker(title, selection: selection) {
            Text("Apple ヘルスケア").tag("apple")
            if oura?.connected == true { Text("Oura").tag("oura") }
        }
    }

    private func reload() async {
        sources = store.profile?.metricSources ?? MetricSources()
        oura = try? await store.api.get("/v1/oura")
    }
}

@MainActor
final class OuraConnector: NSObject, ASWebAuthenticationPresentationContextProviding {
    enum Failure: Error { case cancelled, failed }

    static let redirect = "felstuning-oura://oauth"
    private var session: ASWebAuthenticationSession?

    func authorize(clientID: String) async throws -> String {
        let state = UUID().uuidString
        var parts = URLComponents()
        parts.scheme = "https"
        parts.host = "developer.ouraring.com"
        parts.path = "/authorize"
        parts.queryItems = [.init(name: "response_type", value: "code"), .init(name: "client_id", value: clientID),
                            .init(name: "redirect_uri", value: Self.redirect), .init(name: "scope", value: "daily heartrate"),
                            .init(name: "state", value: state)]
        guard let url = parts.url else { throw Failure.failed }
        return try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "felstuning-oura") { callback, error in
                let items = callback.flatMap { URLComponents(url: $0, resolvingAgainstBaseURL: false)?.queryItems } ?? []
                if let code = items.first(where: { $0.name == "code" })?.value, items.first(where: { $0.name == "state" })?.value == state {
                    continuation.resume(returning: code)
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    continuation.resume(throwing: Failure.cancelled)
                } else {
                    continuation.resume(throwing: Failure.failed)
                }
            }
            self.session = session
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = true
            if !session.start() { continuation.resume(throwing: Failure.failed) }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
}
