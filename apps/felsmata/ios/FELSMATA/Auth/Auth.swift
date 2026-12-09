import AuthenticationServices
import GoogleSignIn
import Supabase
import SwiftUI

enum AuthFailure: Error {
    case notConfigured, cancelled, failed
}

struct SignedInUser: Equatable {
    var id: UUID
    var email: String?
}

/// Google か Apple で本人を確かめ、Supabase のセッションに替える。API にはそのセッションのトークンを付ける。
@MainActor
@Observable
final class Auth {
    enum State: Equatable {
        case restoring, signedOut
        case signedIn(SignedInUser)
    }

    private(set) var state: State = .restoring
    private(set) var isSigningIn = false
    private(set) var failed = false

    @ObservationIgnored let config: AppConfig
    @ObservationIgnored private let client: SupabaseClient?
    @ObservationIgnored private let apple = AppleSignIn()

    init(config: AppConfig = .bundle) {
        self.config = config
        if let url = config.supabaseURL, let key = config.supabaseAnonKey {
            client = SupabaseClient(supabaseURL: url, supabaseKey: key,
                                    options: SupabaseClientOptions(auth: .init(storage: AuthClient.Configuration.defaultLocalStorage)))
        } else {
            client = nil
        }
    }

    func restore() async {
        guard let session = try? await client?.auth.session else {
            state = .signedOut
            return
        }
        state = .signedIn(SignedInUser(id: session.user.id, email: session.user.email))
    }

    func accessToken(for owner: UUID) async throws -> String {
        guard let client else { throw APIClient.Failure.notConfigured }
        guard let session = try? await client.auth.session else {
            state = .signedOut
            throw APIClient.Failure.signedOut(response: nil)
        }
        guard session.user.id == owner else { throw APIClient.Failure.signedOut(response: nil) }
        return session.accessToken
    }

    func signInWithGoogle() async {
        guard config.canSignInWithGoogle else { return }
        await signIn { [self] nonce in
            guard let clientID = config.googleClientID, let presenter = Self.topViewController() else { throw AuthFailure.notConfigured }
            GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID, serverClientID: config.googleServerClientID)
            do {
                let result = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter, hint: nil, additionalScopes: [], nonce: nonce.sha256)
                guard let token = result.user.idToken?.tokenString else { throw AuthFailure.failed }
                return OpenIDConnectCredentials(provider: .google, idToken: token, nonce: nonce.rawValue)
            } catch let error as NSError where error.domain == kGIDSignInErrorDomain && error.code == GIDSignInError.canceled.rawValue {
                throw AuthFailure.cancelled
            }
        }
    }

    func signInWithApple() async {
        guard config.canSignInWithApple else { return }
        await signIn { [self] nonce in
            OpenIDConnectCredentials(provider: .apple, idToken: try await apple.idToken(nonceHash: nonce.sha256), nonce: nonce.rawValue)
        }
    }

    private func signIn(_ credentials: (SignInNonce) async throws -> OpenIDConnectCredentials) async {
        guard let client, !isSigningIn else { return }
        isSigningIn = true
        failed = false
        defer { isSigningIn = false }
        do {
            let session = try await client.auth.signInWithIdToken(credentials: try await credentials(try SignInNonce.generate()))
            state = .signedIn(SignedInUser(id: session.user.id, email: session.user.email))
        } catch AuthFailure.cancelled {
            state = .signedOut
        } catch {
            failed = true
            state = .signedOut
        }
    }

    func signOut() async {
        GIDSignIn.sharedInstance.signOut()
        try? await client?.auth.signOut(scope: .local)
        state = .signedOut
    }

    /// Google タスクの読み取りだけを追加で求め、その場で使うアクセストークンを返す。
    func googleTasksToken() async throws -> String {
        let scope = "https://www.googleapis.com/auth/tasks.readonly"
        guard let clientID = config.googleClientID, let presenter = Self.topViewController() else { throw AuthFailure.notConfigured }
        GIDSignIn.sharedInstance.configuration = GIDConfiguration(clientID: clientID, serverClientID: config.googleServerClientID)
        let user: GIDGoogleUser
        if let current = GIDSignIn.sharedInstance.currentUser, current.grantedScopes?.contains(scope) == true {
            user = try await current.refreshTokensIfNeeded()
        } else if let current = GIDSignIn.sharedInstance.currentUser {
            user = try await current.addScopes([scope], presenting: presenter).user
        } else {
            user = try await GIDSignIn.sharedInstance.signIn(withPresenting: presenter, hint: nil, additionalScopes: [scope]).user
        }
        guard user.grantedScopes?.contains(scope) == true else { throw AuthFailure.cancelled }
        return user.accessToken.tokenString
    }

    @discardableResult
    func handle(_ url: URL) -> Bool {
        GIDSignIn.sharedInstance.handle(url)
    }

    static func topViewController() -> UIViewController? {
        var top = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.rootViewController
        while let presented = top?.presentedViewController { top = presented }
        return top
    }
}

@MainActor
final class AppleSignIn: NSObject, ASAuthorizationControllerDelegate, ASAuthorizationControllerPresentationContextProviding {
    private var controller: ASAuthorizationController?
    private var continuation: CheckedContinuation<String, Error>?

    func idToken(nonceHash: String) async throws -> String {
        guard continuation == nil else { throw AuthFailure.failed }
        return try await withCheckedThrowingContinuation { continuation in
            self.continuation = continuation
            let request = ASAuthorizationAppleIDProvider().createRequest()
            request.requestedScopes = [.email]
            request.nonce = nonceHash
            let controller = ASAuthorizationController(authorizationRequests: [request])
            self.controller = controller
            controller.delegate = self
            controller.presentationContextProvider = self
            controller.performRequests()
        }
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithAuthorization authorization: ASAuthorization) {
        guard let credential = authorization.credential as? ASAuthorizationAppleIDCredential,
              let data = credential.identityToken, let token = String(data: data, encoding: .utf8) else {
            return finish(.failure(AuthFailure.failed))
        }
        finish(.success(token))
    }

    func authorizationController(controller: ASAuthorizationController, didCompleteWithError error: Error) {
        finish(.failure((error as? ASAuthorizationError)?.code == .canceled ? AuthFailure.cancelled : AuthFailure.failed))
    }

    func presentationAnchor(for controller: ASAuthorizationController) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }

    private func finish(_ result: Result<String, Error>) {
        let pending = continuation
        continuation = nil
        controller = nil
        pending?.resume(with: result)
    }
}

/// 外部サービスの認可画面を開き、戻り先の URL を受け取る。
@MainActor
final class WebAuthorization: NSObject, ASWebAuthenticationPresentationContextProviding {
    private var session: ASWebAuthenticationSession?

    func callback(for url: URL, scheme: String, ephemeral: Bool) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            let session = ASWebAuthenticationSession(url: url, callbackURLScheme: scheme) { callback, error in
                if let callback {
                    continuation.resume(returning: callback)
                } else if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    continuation.resume(throwing: AuthFailure.cancelled)
                } else {
                    continuation.resume(throwing: AuthFailure.failed)
                }
            }
            self.session = session
            session.presentationContextProvider = self
            session.prefersEphemeralWebBrowserSession = ephemeral
            if !session.start() { continuation.resume(throwing: AuthFailure.failed) }
        }
    }

    func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first(where: \.isKeyWindow) ?? ASPresentationAnchor()
    }
}

struct SignInView: View {
    @Environment(Auth.self) private var auth

    var body: some View {
        let appleDisabled = auth.isSigningIn || !auth.config.canSignInWithApple
        let googleDisabled = auth.isSigningIn || !auth.config.canSignInWithGoogle
        VStack(spacing: 0) {
            Spacer()
            BubbleText(text: auth.failed ? "うまくいかなかった。もう一度。" : "はじめまして。")
            Image("full_neutral")
                .resizable()
                .scaledToFit()
                .frame(width: 220, height: 220)
                .background(Theme.glow.frame(width: 340, height: 340))
                .accessibilityHidden(true)
            Text("FELSMATA")
                .font(.system(size: 28, weight: .bold))
                .padding(.top, 8)
            Spacer()
            VStack(spacing: 12) {
                SignInWithAppleButton(.signIn) { _ in } onCompletion: { _ in }
                    .signInWithAppleButtonStyle(.white)
                    .frame(height: 54)
                    .clipShape(RoundedRectangle(cornerRadius: Theme.buttonRadius))
                    .allowsHitTesting(false)
                    .overlay {
                        Button { Task { await auth.signInWithApple() } } label: { Color.clear.contentShape(Rectangle()) }
                            .accessibilityLabel("Appleでサインイン")
                    }
                    .disabled(appleDisabled)
                    .opacity(appleDisabled ? 0.5 : 1)
                Button {
                    Task { await auth.signInWithGoogle() }
                } label: {
                    Label("Googleでサインイン", systemImage: "g.circle.fill")
                        .font(.system(size: 17, weight: .bold))
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 54)
                        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                        .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(Theme.line))
                }
                .disabled(googleDisabled)
                .opacity(googleDisabled ? 0.5 : 1)
            }
            if let message = auth.config.signInConfigurationMessage {
                Text(message)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                    .padding(.top, 10)
            }
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 24)
        .screenBackground()
    }
}
