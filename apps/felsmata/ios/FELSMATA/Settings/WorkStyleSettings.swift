import SwiftUI

/// 通話で承認した「進め方」の一覧。変えるのは通話の承認だけで、ここでは基準に戻すだけを行う。
struct WorkStyleSettings: View {
    @Environment(Store.self) private var store
    @State private var weights: [TaskWeightDTO] = []
    @State private var specs: [TaskKindDTO] = []
    @State private var loaded = false
    @State private var loadFailed = false
    @State private var resetFailed = false

    var body: some View {
        SettingsPage(title: "進め方") {
            Section {
                if weights.isEmpty && !loadFailed {
                    Text(loaded ? "基準のままです" : "読み込んでいます").foregroundStyle(Theme.text3)
                }
                ForEach(weights) { weight in
                    HStack(spacing: 12) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(WorkStyle.kindLabel(weight.kind, in: specs) ?? weight.kind)
                                .font(.system(size: 16, weight: .semibold))
                            Text(WorkStyle.phaseName(kind: weight.kind, phaseKey: weight.phaseKey, in: specs) ?? weight.phaseKey)
                                .font(.footnote)
                                .foregroundStyle(Theme.text3)
                        }
                        Spacer(minLength: 8)
                        Text(WorkStyle.state(skip: weight.skip, multiplier: weight.multiplier))
                            .font(.subheadline.weight(.semibold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.text2)
                        Button("元に戻す") { reset(weight) }
                            .font(.subheadline.weight(.semibold))
                            .buttonStyle(.borderless)
                            .frame(minHeight: 44)
                            .accessibilityLabel("\(WorkStyle.kindLabel(weight.kind, in: specs) ?? weight.kind)の\(WorkStyle.phaseName(kind: weight.kind, phaseKey: weight.phaseKey, in: specs) ?? weight.phaseKey)を元に戻す")
                    }
                }
                if loadFailed { Text("読み込めませんでした").foregroundStyle(Theme.text3) }
                if resetFailed { Text("戻せませんでした。もう一度試してください").foregroundStyle(Theme.text2) }
            } footer: {
                Text("通話で承認した変更が並びます。変えるのは通話のときだけで、ここでは基準に戻せます。")
            }
            .listRowBackground(Theme.surface2)
        }
        .task { await reload() }
    }

    private func reset(_ weight: TaskWeightDTO) {
        Task {
            do {
                try await store.resetTaskWeight(kind: weight.kind, phaseKey: weight.phaseKey)
                resetFailed = false
            } catch {
                resetFailed = true
            }
            await reload()
        }
    }

    private func reload() async {
        do {
            weights = try await store.taskWeights()
            loadFailed = false
        } catch {
            loadFailed = true
        }
        if specs.isEmpty { specs = await store.taskKinds() ?? [] }
        loaded = true
    }
}
