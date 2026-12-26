import Foundation
import RegexBuilder

struct APIClient: Sendable {
    enum UnauthorizedResponse: String {
        case invalidToken = "invalid_token"
        case missingToken = "missing_token"
        case unspecified
    }

    enum Failure: Error, Equatable {
        case notConfigured
        case signedOut(response: UnauthorizedResponse?)
        case server(status: Int, code: String)
        case offline

        /// 失敗画面に添える短い理由。問い合わせのときに、どこで止まったかが分かるようにする。
        static func note(for error: Error) -> String {
            switch error {
            case Failure.notConfigured: "接続先が未設定"
            case Failure.signedOut: "サインインの確認に失敗（401）"
            case Failure.server(let status, let code): "サーバー \(status) \(code)"
            case Failure.offline: "通信できない"
            case is DecodingError: "応答の形式が違う"
            default: "不明なエラー"
            }
        }
    }

    typealias Transport = @Sendable (URLRequest) async throws -> (Data, HTTPURLResponse)

    let baseURL: URL
    let accessToken: @Sendable () async throws -> String
    var transport: Transport = APIClient.network

    static let network: Transport = { request in
        do {
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse else { throw Failure.offline }
            return (data, http)
        } catch is URLError {
            throw Failure.offline
        }
    }

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        decoder.dateDecodingStrategy = .custom { decoder in
            let text = try decoder.singleValueContainer().decode(String.self)
            guard let date = Timestamp.parse(text) else {
                throw DecodingError.dataCorrupted(.init(codingPath: decoder.codingPath, debugDescription: "日時として読めない"))
            }
            return date
        }
        return decoder
    }()

    static let encoder: JSONEncoder = {
        let encoder = JSONEncoder()
        encoder.dateEncodingStrategy = .custom { date, encoder in
            var container = encoder.singleValueContainer()
            try container.encode(Timestamp.format(date))
        }
        return encoder
    }()

    func get<Response: Decodable>(_ path: String) async throws -> Response {
        try Self.decoder.decode(Response.self, from: try await perform("GET", path, body: nil))
    }

    func send<Body: Encodable, Response: Decodable>(_ method: String, _ path: String, _ body: Body,
                                                    timeout: TimeInterval = 30) async throws -> Response {
        try Self.decoder.decode(Response.self, from: try await perform(method, path, body: try Self.encoder.encode(body), timeout: timeout))
    }

    func send<Body: Encodable>(_ method: String, _ path: String, _ body: Body) async throws {
        _ = try await perform(method, path, body: try Self.encoder.encode(body))
    }

    func delete(_ path: String) async throws {
        _ = try await perform("DELETE", path, body: nil)
    }

    func introductionSpeech(_ id: UUID, topic: String?) async throws -> Data {
        struct Input: Encodable { let topic: String? }
        if let topic, AgentIntroduction.topics[topic] == nil { throw Failure.server(status: 400, code: "invalid_topic") }
        return try await perform("POST", "/v1/mcp/introductions/\(id.uuidString)/speech" + AgentIntroduction.Format.current.suffix,
                                 body: Self.encoder.encode(Input(topic: topic)), timeout: 14, audio: true)
    }

    func audio<Body: Encodable>(_ path: String, _ body: Body) async throws -> Data {
        try await perform("POST", path, body: Self.encoder.encode(body), timeout: 14, audio: true)
    }

    private func perform(_ method: String, _ path: String, body: Data?, timeout: TimeInterval = 30,
                         audio: Bool = false) async throws -> Data {
        let uuid = /[0-9A-Fa-f]{8}(?:-[0-9A-Fa-f]{4}){3}-[0-9A-Fa-f]{12}/
        let normalizedPath = path.replacing(uuid) { $0.output.lowercased() }
        guard let url = URL(string: normalizedPath, relativeTo: baseURL) else { throw Failure.notConfigured }
        var request = URLRequest(url: url)
        request.httpMethod = method
        request.timeoutInterval = timeout
        if audio {
            request.setValue("audio/mpeg", forHTTPHeaderField: "Accept")
            request.cachePolicy = .reloadIgnoringLocalCacheData
        }
        request.setValue("Bearer \(try await accessToken())", forHTTPHeaderField: "Authorization")
        if let body {
            let jsonUUIDValue = Regex {
                /(?:^|:|,|\[)\s*"/
                uuid
                /"(?!\s*:)/
            }
            let json = String(decoding: body, as: UTF8.self)
            request.httpBody = Data(json.replacing(jsonUUIDValue) { $0.output.lowercased() }.utf8)
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        try Task.checkCancellation()
        let (data, response) = try await transport(request)
        guard (200..<300).contains(response.statusCode) else {
            let code = (try? JSONDecoder().decode([String: String].self, from: data))?["error"] ?? ""
            if response.statusCode == 401 {
                throw Failure.signedOut(response: UnauthorizedResponse(rawValue: code) ?? .unspecified)
            }
            throw Failure.server(status: response.statusCode, code: code)
        }
        if audio, response.mimeType?.lowercased() != "audio/mpeg" || data.isEmpty || data.count > 512_000 {
            throw Failure.server(status: response.statusCode, code: "invalid_audio")
        }
        return data
    }
}

/// Postgres と ISO 8601 の日時。小数秒の桁数がまちまちなので、秒までに切ってから読む。
enum Timestamp {
    private static let formatter: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    static func parse(_ text: String) -> Date? {
        formatter.date(from: text.replacing(/\.\d+/, with: ""))
    }

    static func format(_ date: Date) -> String {
        formatter.string(from: date)
    }

    static var localCalendar: Calendar { gregorian(.current) }

    private static func gregorian(_ calendar: Calendar) -> Calendar {
        guard calendar.identifier != .gregorian else { return calendar }
        var civil = Calendar(identifier: .gregorian)
        civil.timeZone = calendar.timeZone
        civil.firstWeekday = calendar.firstWeekday
        return civil
    }

    /// 記録の日付は端末の時間帯を使い、読み書きともに西暦でそろえる。
    static func day(_ date: Date, calendar: Calendar = localCalendar) -> String {
        let parts = gregorian(calendar).dateComponents([.year, .month, .day], from: date)
        return String(format: "%04d-%02d-%02d", parts.year ?? 0, parts.month ?? 0, parts.day ?? 0)
    }

    /// 日本国内向けの Worker の TIME_ZONE（Asia/Tokyo）に計画日の読み書きをそろえる。
    static let planCalendar: Calendar = {
        guard let tokyo = TimeZone(identifier: "Asia/Tokyo") else {
            preconditionFailure("計画日に必要な Asia/Tokyo が見つかりません")
        }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = tokyo
        return calendar
    }()

    static func planDay(_ date: Date, calendar: Calendar = planCalendar) -> String {
        day(date.addingTimeInterval(-4 * 3600), calendar: calendar)
    }

    static func date(day: String, calendar: Calendar = localCalendar) -> Date? {
        let parts = day.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return gregorian(calendar).date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }
}
