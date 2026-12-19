import CryptoKit
import Foundation

struct CaptureChunk: Equatable {
    let captureID: UUID
    let text: String
}

struct CaptureAPIErrorInfo: Equatable {
    let detail: CaptureFailureDetail
    let status: Int
    let code: String
}

enum CaptureChunking {
    static let maxCharacters = 18_000
    private static let boundaries: Set<Character> = ["\n", "。", "？", "！", ".", "?", "!", "、", " "]

    static func split(_ transcript: String, baseID: UUID, maxCharacters: Int = Self.maxCharacters) -> [CaptureChunk] {
        let trimmed = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty, maxCharacters > 0 else { return [] }
        if trimmed.count <= maxCharacters {
            return [CaptureChunk(captureID: baseID, text: trimmed)]
        }

        let characters = Array(trimmed)
        var chunks: [CaptureChunk] = []
        var start = 0
        while start < characters.count {
            while start < characters.count, characters[start].isWhitespace || characters[start].isNewline {
                start += 1
            }
            guard start < characters.count else { break }

            let hardEnd = min(characters.count, start + maxCharacters)
            var end = hardEnd
            if hardEnd < characters.count {
                let minSplit = start + (maxCharacters * 3) / 4
                for index in stride(from: hardEnd - 1, through: minSplit, by: -1) {
                    if Self.boundaries.contains(characters[index]) {
                        end = index + 1
                        break
                    }
                }
            }
            let part = String(characters[start..<end]).trimmingCharacters(in: .whitespacesAndNewlines)
            if !part.isEmpty {
                let id = chunks.isEmpty ? baseID : chunkID(base: baseID, index: chunks.count)
                chunks.append(CaptureChunk(captureID: id, text: part))
            }
            start = end
        }
        return chunks
    }

    static func chunkID(base: UUID, index: Int) -> UUID {
        guard index > 0 else { return base }
        let seed = "felsmata-capture-chunk:\(base.uuidString.lowercased()):\(index)"
        var bytes = Array(SHA256.hash(data: Data(seed.utf8)).prefix(16))
        bytes[6] = (bytes[6] & 0x0F) | 0x50
        bytes[8] = (bytes[8] & 0x3F) | 0x80
        return UUID(uuid: (
            bytes[0], bytes[1], bytes[2], bytes[3],
            bytes[4], bytes[5], bytes[6], bytes[7],
            bytes[8], bytes[9], bytes[10], bytes[11],
            bytes[12], bytes[13], bytes[14], bytes[15]
        ))
    }

    static func classifyAPIError(_ error: Error) -> CaptureAPIErrorInfo {
        switch error {
        case APIClient.Failure.offline:
            return CaptureAPIErrorInfo(detail: .networkOffline, status: 0, code: "offline")
        case APIClient.Failure.signedOut:
            return CaptureAPIErrorInfo(detail: .authRequired, status: 401, code: "signed_out")
        case APIClient.Failure.notConfigured:
            return CaptureAPIErrorInfo(detail: .apiOther, status: 0, code: "not_configured")
        case APIClient.Failure.server(let status, let code):
            let sanitized = code.isEmpty ? "http_\(status)" : code
            if (400..<500).contains(status) {
                return CaptureAPIErrorInfo(detail: .apiClientError, status: status, code: sanitized)
            }
            if (500..<600).contains(status) {
                return CaptureAPIErrorInfo(detail: .apiServerError, status: status, code: sanitized)
            }
            return CaptureAPIErrorInfo(detail: .apiOther, status: status, code: sanitized)
        case is DecodingError:
            return CaptureAPIErrorInfo(detail: .apiDecodingError, status: 0, code: "decoding_error")
        case let urlError as URLError:
            return CaptureAPIErrorInfo(detail: .networkOffline, status: urlError.errorCode, code: "url_error")
        default:
            let nsError = error as NSError
            return CaptureAPIErrorInfo(detail: .apiOther, status: nsError.code, code: nsError.domain)
        }
    }
}
