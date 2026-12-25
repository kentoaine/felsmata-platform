import Foundation

struct WatchCaptureContext: Equatable {
    private static let speechReadyKey = "speechReady"
    static let generationKey = "captureGeneration"

    let generation: UUID?
    let speechReady: Bool

    var dictionary: [String: Any] {
        var context: [String: Any] = [Self.speechReadyKey: speechReady]
        context[Self.generationKey] = generation?.uuidString
        return context
    }
}

extension WatchCaptureContext {
    init(_ dictionary: [String: Any]) {
        generation = (dictionary[Self.generationKey] as? String).flatMap(UUID.init(uuidString:))
        speechReady = dictionary[Self.speechReadyKey] as? Bool == true
    }
}

struct WatchCaptureStart: Codable, Equatable {
    let generation: UUID
    let startedAt: Date
}

struct WatchCaptureReference: Codable, Equatable {
    let id: UUID
    let generation: UUID
}

struct WatchCaptureMetadata: Codable, Equatable {
    static let retentionInterval: TimeInterval = 24 * 60 * 60

    let id: UUID
    let start: WatchCaptureStart
    let finishedAt: Date

    var reference: WatchCaptureReference { WatchCaptureReference(id: id, generation: start.generation) }

    var dictionary: [String: Any] {
        [WatchMessage.captureKey: true, "captureID": id.uuidString,
         WatchCaptureContext.generationKey: start.generation.uuidString,
         "startedAt": start.startedAt, "finishedAt": finishedAt]
    }

    func canTransfer(at now: Date) -> Bool {
        start.startedAt <= finishedAt && finishedAt <= now && now.timeIntervalSince(finishedAt) < Self.retentionInterval
    }
}

extension WatchCaptureMetadata {
    init?(_ dictionary: [String: Any]?) {
        guard let dictionary, dictionary[WatchMessage.captureKey] as? Bool == true,
              let rawID = dictionary["captureID"] as? String, let id = UUID(uuidString: rawID),
              let rawGeneration = dictionary[WatchCaptureContext.generationKey] as? String,
              let generation = UUID(uuidString: rawGeneration),
              let start = dictionary["startedAt"] as? Date, start.timeIntervalSinceReferenceDate.isFinite,
              let end = dictionary["finishedAt"] as? Date, end.timeIntervalSinceReferenceDate.isFinite, start <= end else { return nil }
        self.init(id: id, start: WatchCaptureStart(generation: generation, startedAt: start), finishedAt: end)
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
    let generation: UUID?
    let attempt: Int
    let outcome: CaptureOutcome
    let detail: CaptureFailureDetail?

    init(capture: WatchCaptureReference, attempt: Int, outcome: CaptureOutcome, detail: CaptureFailureDetail? = nil) {
        id = capture.id
        generation = capture.generation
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

    var forStorage: Self {
        guard case .result(.success) = phase else { return self }
        var state = Self(metadata: metadata)
        state.phase = .checkOnPhone
        return state
    }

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

    mutating func requestReview(_ reference: WatchCaptureReference) -> Bool {
        guard metadata.reference == reference, phase == .extracting || phase == .transferFailed else { return false }
        phase = .checkOnPhone
        return true
    }

    mutating func transferFailed(id: UUID) {
        guard id == metadata.id, lastAttempt == 0 else { return }
        phase = .transferFailed
    }

    mutating func receive(_ reply: WatchCaptureReply) -> Bool {
        guard reply.id == metadata.id, reply.generation == metadata.start.generation,
              reply.attempt > lastAttempt else { return false }
        if case .result(let outcome) = phase, !outcome.isRetryable { return false }
        lastAttempt = reply.attempt
        phase = .result(reply.outcome)
        failureDetail = reply.detail
        return true
    }
}
