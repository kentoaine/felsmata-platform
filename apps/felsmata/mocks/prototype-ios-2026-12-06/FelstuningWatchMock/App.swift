import SwiftUI

@main
struct FelstuningWatchMockApp: App {
    var body: some Scene {
        WindowGroup {
            WatchHomeView()
                .preferredColorScheme(.dark)
                .tint(Theme.action)
        }
    }
}

struct WatchHomeView: View {
    @State private var recording = false
    @State private var calling = false

    var body: some View {
        VStack(spacing: 6) {
            Image("face_neutral")
                .resizable()
                .scaledToFit()
                .frame(height: 62)
                .accessibilityHidden(true)
            VStack(spacing: 1) {
                Label("いまやる", systemImage: "scope")
                    .font(.system(size: 11, weight: .bold))
                    .foregroundStyle(Theme.action)
                Text("発表資料の作成")
                    .font(.system(size: 15, weight: .bold))
                    .lineLimit(1)
                    .minimumScaleFactor(0.8)
            }
            Spacer(minLength: 2)
            HStack(spacing: 14) {
                WatchRoundButton(symbol: "mic.fill", label: "録音する", size: 62,
                                 background: Theme.lavender, foreground: .black) { recording = true }
                WatchRoundButton(symbol: "phone.fill", label: "通話する", size: 62,
                                 background: Theme.fill, foreground: .white) { calling = true }
            }
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.bg.ignoresSafeArea())
        .fullScreenCover(isPresented: $recording) { WatchRecordView() }
        .fullScreenCover(isPresented: $calling) { WatchCallView() }
    }
}

struct WatchRoundButton: View {
    let symbol: String
    let label: String
    var size: CGFloat = 48
    var background: Color = Theme.surface2
    var foreground: Color = Theme.text2
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol)
                .font(.system(size: size * 0.4, weight: .semibold))
                .foregroundStyle(foreground)
                .frame(width: size, height: size)
                .background(background, in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(label)
    }
}

struct WatchDoneView: View {
    let symbol: String
    let text: String
    let close: () -> Void

    var body: some View {
        VStack(spacing: 8) {
            Image(systemName: symbol)
                .font(.system(size: 30, weight: .bold))
                .foregroundStyle(Theme.action)
                .frame(width: 64, height: 64)
                .background(Theme.action.opacity(0.16), in: Circle())
            Text(text)
                .font(.system(size: 15, weight: .semibold))
                .multilineTextAlignment(.center)
            Button("OK", action: close)
                .tint(Theme.fill)
        }
        .padding(.horizontal, 8)
    }
}
