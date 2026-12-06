import SwiftUI

struct SettingsView: View {
    @Environment(\.dismiss) private var dismiss

    private let groups: [[(symbol: String, name: String, value: String)]] = [
        [("phone", "通話", ""), ("bell", "通知", ""), ("person", "声とキャラクター", ""), ("bed.double", "起床・就寝", "0:00")],
        [("heart", "ヘルスケア", ""), ("calendar", "カレンダー", ""), ("sparkles", "AIエージェント", ""), ("lock", "データ", "")],
    ]

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack(spacing: 14) {
                        Image("face_happy")
                            .resizable()
                            .scaledToFit()
                            .frame(width: 64, height: 64)
                            .accessibilityHidden(true)
                        Text("FELSTUNING").font(.system(size: 20, weight: .bold))
                    }
                    .listRowBackground(Color.clear)
                }
                ForEach(Array(groups.enumerated()), id: \.offset) { _, group in
                    Section {
                        ForEach(group, id: \.name) { row in
                            HStack(spacing: 12) {
                                Image(systemName: row.symbol)
                                    .font(.system(size: 14, weight: .semibold))
                                    .foregroundStyle(Theme.text2)
                                    .frame(width: 30, height: 30)
                                    .background(Color(hex: 0x33353C), in: RoundedRectangle(cornerRadius: 8))
                                Text(row.name).font(.system(size: 16, weight: .semibold))
                                Spacer()
                                Text(row.value).monospacedDigit().foregroundStyle(Theme.text3)
                                Image(systemName: "chevron.right")
                                    .font(.system(size: 13, weight: .semibold))
                                    .foregroundStyle(Theme.text3)
                            }
                            .listRowBackground(Theme.surface2)
                        }
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.surface)
            .navigationTitle("設定")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button {
                        dismiss()
                    } label: {
                        Image(systemName: "xmark")
                    }
                    .accessibilityLabel("閉じる")
                }
            }
        }
    }
}
