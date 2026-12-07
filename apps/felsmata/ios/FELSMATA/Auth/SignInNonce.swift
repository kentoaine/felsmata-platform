import CryptoKit
import Foundation
import Security

/// An ephemeral value belonging to one interactive sign-in attempt only.
struct SignInNonce {
    let rawValue: String

    var sha256: String {
        SHA256.hash(data: Data(rawValue.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    static func generate(
        randomBytes: (Int, UnsafeMutableRawPointer) -> OSStatus = { count, buffer in
            SecRandomCopyBytes(kSecRandomDefault, count, buffer)
        }
    ) throws -> SignInNonce {
        var bytes = [UInt8](repeating: 0, count: 32)
        let status = bytes.withUnsafeMutableBytes { buffer -> OSStatus in
            guard let address = buffer.baseAddress else { return errSecParam }
            return randomBytes(buffer.count, address)
        }
        guard status == errSecSuccess else { throw AuthFailure.failed }
        return SignInNonce(rawValue: bytes.map { String(format: "%02x", $0) }.joined())
    }
}
