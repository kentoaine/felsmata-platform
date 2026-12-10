import Foundation

/// APNs の宛先の申告。ビルド設定（APS_ENVIRONMENT）から決める。
/// Release を開発署名で実機に入れると署名後の aps-environment とずれるが、サーバーは BadDeviceToken のときもう一方の環境で送り直す。
enum PushEnvironment: String, Encodable, Equatable {
    case sandbox, production

    init(apsEnvironment: String?) {
        self = apsEnvironment == "development" ? .sandbox : .production
    }
}

/// Info.plist（中身は `Config/App.xcconfig`）から読む接続先。値が未設定のときは nil を返す。
struct AppConfig: Equatable {
    var supabaseURL: URL?
    var supabaseAnonKey: String?
    var googleClientID: String?
    var googleServerClientID: String?
    var apiURL: URL?
    var pushEnvironment: PushEnvironment

    static var bundle: AppConfig { AppConfig(info: Bundle.main.infoDictionary ?? [:]) }

    init(info: [String: Any]) {
        supabaseURL = Self.url(info["SUPABASE_URL"] as? String)
        supabaseAnonKey = Self.value(info["SUPABASE_ANON_KEY"] as? String)
        googleClientID = Self.value(info["GIDClientID"] as? String)
        googleServerClientID = Self.value(info["GIDServerClientID"] as? String)
        apiURL = Self.url(info["FELSMATA_API_URL"] as? String)
        pushEnvironment = PushEnvironment(apsEnvironment: info["APS_ENVIRONMENT"] as? String)
    }

    var hasSupabase: Bool { supabaseURL != nil && supabaseAnonKey != nil }
    private var hasSignInEndpoints: Bool { hasSupabase && apiURL != nil }
    var canSignInWithApple: Bool { hasSignInEndpoints }
    var canSignInWithGoogle: Bool { hasSignInEndpoints && googleClientID != nil }

    var signInConfigurationMessage: String? {
        if !hasSupabase {
            return apiURL == nil && googleClientID == nil ? "接続先が未設定です" : "Supabaseが未設定です"
        }
        if apiURL == nil { return "APIが未設定です" }
        return googleClientID == nil ? "Googleの接続先が未設定です" : nil
    }

    /// 未設定のプレースホルダ（REPLACE や展開されなかった $(...)）を除く。
    static func value(_ raw: String?) -> String? {
        guard let raw = raw?.trimmingCharacters(in: .whitespacesAndNewlines),
              !raw.isEmpty, !raw.contains("REPLACE"), !raw.contains("$(") else { return nil }
        return raw
    }

    /// xcconfig では `//` がコメントになるため、`https:/$()/host` の形で書かれた URL を直して読む。
    static func url(_ raw: String?) -> URL? {
        guard var text = value(raw) else { return nil }
        if text.hasPrefix("https:/"), !text.hasPrefix("https://") {
            text = text.replacingOccurrences(of: "https:/", with: "https://")
        }
        while text.hasSuffix("/") { text.removeLast() }
        guard let url = URL(string: text), url.scheme?.lowercased() == "https",
              let host = url.host, host.contains("."), url.user == nil, url.password == nil else { return nil }
        return url
    }
}
