import Foundation

struct WatchCaptureMetadata: Codable, Equatable {
    static let retentionInterval: TimeInterval = 24 * 60 * 60
    static let speechReadyKey = "speechReady"

    let id: UUID
    let finishedAt: Date

    var dictionary: [String: Any] {
        [WatchMessage.captureKey: true, "captureID": id.uuidString, "finishedAt": finishedAt.timeIntervalSince1970]
    }
}

extension WatchCaptureMetadata {
    init?(_ dictionary: [String: Any]?) {
        guard dictionary?[WatchMessage.captureKey] as? Bool == true,
              let rawID = dictionary?["captureID"] as? String, let id = UUID(uuidString: rawID),
              let seconds = dictionary?["finishedAt"] as? TimeInterval, seconds.isFinite else { return nil }
        self.init(id: id, finishedAt: Date(timeIntervalSince1970: seconds))
    }
}

enum CaptureFailureDetail: String, Codable, Equatable {
    case speechNotDetermined
    case speechDenied
    case speechOnDeviceUnavailable
    case speechUnavailable
    case speechEmpty
    case speechFailed
    case networkOffline
    case authRequired
    case apiClientError
    case apiServerError
    case apiDecodingError
    case apiOther

    var requiresSpeechPermission: Bool {
        self == .speechNotDetermined || self == .speechDenied
    }

    var text: String {
        switch self {
        case .speechNotDetermined: "音声認識の許可が必要です"
        case .speechDenied: "音声認識が許可されていません"
        case .speechOnDeviceUnavailable: "端末内の日本語音声認識が使えません"
        case .speechUnavailable: "音声認識を一時的に使えません"
        case .speechEmpty: "話し声が聞き取れませんでした"
        case .speechFailed: "文字起こしに失敗しました"
        case .networkOffline: "通信できず登録できませんでした"
        case .authRequired: "再サインインが必要です"
        case .apiClientError: "送信できず登録できませんでした"
        case .apiServerError: "サーバーの障害で登録できませんでした"
        case .apiDecodingError: "応答を読めず登録できませんでした"
        case .apiOther: "タスクを登録できませんでした"
        }
    }

    var shortWatchText: String {
        switch self {
        case .speechNotDetermined, .speechDenied: "iPhone で音声認識を許可"
        case .speechOnDeviceUnavailable, .speechUnavailable: "音声認識が使えません"
        case .speechEmpty: "聞き取れませんでした"
        case .speechFailed: "文字にできませんでした"
        case .networkOffline: "通信できませんでした"
        case .authRequired: "iPhone で再ログイン"
        case .apiClientError, .apiServerError, .apiDecodingError, .apiOther: "登録できませんでした"
        }
    }
}

enum CaptureOutcome: Codable, Equatable {
    case transcriptionFailed, noTasks, apiFailed
    case success([WatchCandidate])

    static func registered(_ candidates: [WatchCandidate]) -> Self {
        candidates.isEmpty ? .noTasks : .success(candidates)
    }

    var isRetryable: Bool {
        switch self {
        case .transcriptionFailed, .apiFailed: true
        case .noTasks, .success: false
        }
    }

    var logCode: Int {
        switch self {
        case .transcriptionFailed: 1
        case .noTasks: 2
        case .apiFailed: 3
        case .success: 4
        }
    }

    var text: String {
        switch self {
        case .transcriptionFailed: "文字にできませんでした"
        case .noTasks: "タスクはありませんでした"
        case .apiFailed: "タスクを登録できませんでした"
        case .success(let tasks): "Inbox に \(tasks.count)件"
        }
    }

    var symbol: String {
        switch self {
        case .transcriptionFailed: "waveform.slash"
        case .noTasks: "tray"
        case .apiFailed: "exclamationmark.icloud"
        case .success: "tray.and.arrow.down"
        }
    }
}

struct WatchCaptureReply: Codable, Equatable {
    let id: UUID
    let attempt: Int
    let outcome: CaptureOutcome
    let detail: CaptureFailureDetail?

    init(id: UUID, attempt: Int, outcome: CaptureOutcome, detail: CaptureFailureDetail? = nil) {
        self.id = id
        self.attempt = attempt
        self.outcome = outcome
        self.detail = detail
    }
}

struct WatchCaptureState: Codable, Equatable {
    enum Phase: Codable, Equatable {
        case extracting, checkOnPhone, transferFailed
        case result(CaptureOutcome)
    }

    let metadata: WatchCaptureMetadata
    private(set) var phase: Phase = .extracting
    private(set) var lastAttempt = 0
    private(set) var failureDetail: CaptureFailureDetail?

    init(metadata: WatchCaptureMetadata) {
        self.metadata = metadata
    }

    var deadline: Date { metadata.finishedAt.addingTimeInterval(60) }

    var displayText: String {
        switch phase {
        case .extracting: "タスクを探しています"
        case .checkOnPhone: "iPhone で確認"
        case .transferFailed: "録音を送れませんでした"
        case .result(let outcome): failureDetail?.shortWatchText ?? outcome.text
        }
    }

    mutating func checkTimeout(at now: Date) {
        if phase == .extracting && now >= deadline { phase = .checkOnPhone }
    }

    mutating func transferFailed(id: UUID) {
        guard id == metadata.id, lastAttempt == 0 else { return }
        phase = .transferFailed
    }

    mutating func receive(_ reply: WatchCaptureReply) -> Bool {
        guard reply.id == metadata.id, reply.attempt > lastAttempt else { return false }
        if case .result(let outcome) = phase, !outcome.isRetryable { return false }
        lastAttempt = reply.attempt
        phase = .result(reply.outcome)
        failureDetail = reply.detail
        return true
    }
}
