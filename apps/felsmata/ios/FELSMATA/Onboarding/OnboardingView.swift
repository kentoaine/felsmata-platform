import SwiftUI

struct OnboardingView: View {
    @Environment(Store.self) private var store

    var body: some View {
        if let owner = store.profile?.userId {
            OnboardingFlow(store: store, owner: owner)
                .id(ObjectIdentifier(store))
                .id(owner)
        }
    }

    enum Step: Int, CaseIterable {
        case name, permissions, agent

        var next: Step { Step(rawValue: rawValue + 1) ?? self }
        var previous: Step { Step(rawValue: rawValue - 1) ?? self }

        static let nicknameLimit = 40

        func completion(nickname: String, ringForCalls: Bool = false) -> ProfilePatch? {
            let name = nickname.trimmingCharacters(in: .whitespacesAndNewlines)
            guard self == .agent, name.utf16.count <= Self.nicknameLimit else { return nil }
            var patch = ProfilePatch(displayName: name.isEmpty ? nil : name, onboarded: true)
            if ringForCalls {
                patch.ringForCalls = true
                CallTimeSetting(.morning).write(to: &patch)
                CallTimeSetting(.evening).write(to: &patch)
            }
            return patch
        }
    }
}

private struct OnboardingFlow: View {
    typealias Step = OnboardingView.Step
    let store: Store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var typeSize
    @FocusState private var editing: Bool
    /// Mac で貼るあいだに終了されても、同じ歩から続ける。
    @AppStorage private var step: Step
    @AppStorage private var nickname: String
    @AppStorage private var calls: OnboardingPermissions.Choices.Calls
    @State private var saving = false
    @State private var failed = false
    @State private var answering = false
    /// 保存に失敗しても、押し直したあとに通話へ進む。
    @State private var calling = false
    @State private var permissions = OnboardingPermissions.Choices()

    init(store: Store, owner: UUID) {
        self.store = store
        _step = AppStorage(wrappedValue: .name, "onboarding.step.\(owner)")
        _nickname = AppStorage(wrappedValue: "", "onboarding.nickname.\(owner)")
        _calls = AppStorage(wrappedValue: .off, "onboarding.calls.\(owner)")
    }

    private var name: String { nickname.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var busy: Bool {
        saving || answering || permissions.requesting || store.intake.replying != nil || store.intake.paste.phase == .sending
    }

    var body: some View {
        VStack(spacing: 0) {
            header
            ScrollView {
                VStack(spacing: 16) {
                    BubbleText(text: line)
                        .multilineTextAlignment(.center)
                        .accessibilityAddTraits(.isHeader)
                    Image(step == .name ? "full_cheer" : "face_neutral")
                        .resizable().scaledToFit()
                        .frame(height: step == .name && !editing && !typeSize.isAccessibilitySize ? 224 : 108)
                        .accessibilityHidden(true)
                    content
                    if saving { ProgressView("計画を読み込んでいます") }
                    if failed {
                        Text("保存できませんでした。もう一度お試しください。")
                            .font(.subheadline).foregroundStyle(Theme.text2)
                        PrimaryButton("もう一度保存", symbol: "arrow.clockwise", action: finish)
                    }
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 24)
                .frame(maxWidth: .infinity)
            }
            .id(step)
            .scrollDismissesKeyboard(.interactively)
            if step != .agent {
                PrimaryButton("つぎへ", symbol: "arrow.right", action: advance)
                    .dimmedWhenDisabled(busy || name.utf16.count > Step.nicknameLimit)
                    .accessibilityIdentifier("onboarding-next")
                    .padding(.horizontal, 20)
                    .padding(.vertical, 8)
            }
        }
        .screenBackground()
        .onAppear { permissions.calls = calls }
        .onChange(of: permissions.calls) { calls = permissions.calls }
        .onChange(of: step) { failed = false }
        .animation(reduceMotion ? nil : .easeOut(duration: 0.25), value: step)
    }

    private var header: some View {
        HStack(spacing: 12) {
            Button { step = step.previous } label: {
                Image(systemName: "chevron.left")
                    .font(.headline)
                    .foregroundStyle(Theme.text2)
                    .frame(width: 44, height: 44)
            }
            .opacity(step == .name ? 0 : 1)
            .disabled(step == .name || busy)
            .accessibilityLabel("戻る")
            HStack(spacing: 6) {
                ForEach(Step.allCases, id: \.self) { item in
                    Capsule()
                        .fill(item.rawValue <= step.rawValue ? Theme.action : Theme.track)
                        .frame(width: item == step ? 28 : 10, height: 6)
                }
            }
            .frame(maxWidth: .infinity)
            .accessibilityElement()
            .accessibilityLabel("初回設定の進み具合")
            .accessibilityValue("\(step.rawValue + 1) / \(Step.allCases.count)")
            Text("\(step.rawValue + 1) / \(Step.allCases.count)")
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .monospacedDigit()
                .frame(minWidth: 44)
                .accessibilityHidden(true)
        }
        .padding(.horizontal, 12)
        .padding(.top, 4)
    }

    private var line: String {
        switch step {
        case .name: "はじめまして。なんて呼べばいい？"
        case .permissions: "使いたいものだけ、選んでね。"
        case .agent:
            if store.intake.firstReview != nil {
                store.firstPasteChoice == nil ? "今日の計画を見てみよう。" : "これで合ってる？"
            } else {
                name.isEmpty ? "いつものAIに、やることを聞いてみる？" : "\(name)のやること、いつものAIに聞いてみる？"
            }
        }
    }

    @ViewBuilder private var content: some View {
        switch step {
        case .name:
            TextField("呼び名（任意）", text: $nickname)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .font(.headline)
                .padding(.horizontal, 16)
                .frame(minHeight: 52)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .focused($editing)
                .submitLabel(.next)
                .onSubmit(advance)
                .accessibilityIdentifier("onboarding-nickname")
            if name.utf16.count > Step.nicknameLimit {
                Text("呼び名をもう少し短くしてください。").font(.subheadline).foregroundStyle(Theme.text2)
            }
        case .permissions:
            OnboardingPermissions(choices: $permissions)
        case .agent:
            if !failed {
                OnboardingAgentStart(answering: $answering) {
                    calling = $0
                    finish()
                }
                .disabled(busy)
            }
        }
    }

    private func advance() {
        guard !busy, name.utf16.count <= Step.nicknameLimit else { return }
        editing = false
        step = step.next
    }

    private func finish() {
        guard !busy, let patch = step.completion(nickname: nickname, ringForCalls: permissions.calls != .off) else { return }
        saving = true
        failed = false
        Task {
            defer { saving = false }
            do {
                try await store.finishOnboarding(patch)
                failed = store.needsOnboarding
                if !failed {
                    (step, nickname, calls) = (.name, "", .off)
                    if calling { store.startCall(.intake) }
                }
            } catch {
                failed = true
            }
        }
    }
}

extension Store {
    func finishOnboarding(_ patch: ProfilePatch) async throws {
        guard needsOnboarding, let owner = profile?.userId, !schedulingStopped else { return }
        try await update(patch, now: sources.now())
        guard profile?.userId == owner, !schedulingStopped, !needsOnboarding else { return }
        tab = .home
        showsConfirmations = false
        intake.firstReview = nil
        await refreshDay()
    }
}
