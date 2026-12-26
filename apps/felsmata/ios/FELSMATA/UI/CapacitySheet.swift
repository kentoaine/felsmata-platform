import SwiftUI

struct CapacityStrip: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let capacity = store.capacity
        Button(action: store.showCapacity) {
            let layout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(spacing: 12))
            HStack(spacing: 8) {
                layout {
                    Label("今日の余力", systemImage: "leaf").foregroundStyle(Theme.text2)
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    Text(capacity.word).multilineTextAlignment(.leading)
                }
                if typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                Image(systemName: "chevron.right").font(.caption.weight(.bold)).foregroundStyle(Theme.text3)
            }
            .font(.subheadline.weight(.semibold))
            .padding(.horizontal, 16)
            .padding(.vertical, 4)
            .frame(minHeight: 48)
            .card()
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("今日の余力、\(capacity.word)")
        .accessibilityHint("内訳といまの調子を開く")
    }
}

struct CapacitySheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let capacity = store.capacity
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Label(capacity.word, systemImage: "leaf")
                        .font(.title2.bold())
                        .foregroundStyle(Theme.action)
                    if !capacity.changes.isEmpty {
                        section(capacity.summary?.word == nil ? "今日の計画" : "余力の見込み") {
                            ForEach(Array(capacity.changes.enumerated()), id: \.offset) { _, line in
                                row(line, symbol: "slider.horizontal.3", tint: Theme.action)
                            }
                        }
                    }
                    section("何を見たか") {
                        row("睡眠", symbol: "moon.fill", tint: Theme.lavender, value: capacity.sleepWord)
                        if let recovery = store.condition?.recovery {
                            row(recovery.title, symbol: "heart.fill", tint: Theme.lavender, value: recovery.word ?? recovery.pendingMessage)
                        }
                        if let word = capacity.feelingWord {
                            row("あなたの言葉", symbol: "bubble.left.fill", tint: Theme.lavender, value: word)
                        }
                    }
                    section("いまの調子") { feelings }
                }
                .padding(20)
            }
            .screenBackground()
            .navigationTitle("今日の余力")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel("閉じる")
                }
            }
        }
    }

    private func section<Content: View>(_ title: String, @ViewBuilder content: () -> Content) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(title)
                .font(.footnote.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .accessibilityAddTraits(.isHeader)
            content()
        }
    }

    private func row(_ title: String, symbol: String, tint: Color, value: String? = nil) -> some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 12))
        return layout {
            Label { Text(title) } icon: { Image(systemName: symbol).foregroundStyle(tint) }
                .font(.subheadline.weight(.semibold))
            if let value {
                Spacer(minLength: 0)
                Text(value).font(.subheadline).monospacedDigit().foregroundStyle(Theme.text2)
            }
        }
        .frame(maxWidth: .infinity, minHeight: 32, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private var feelings: some View {
        let now = store.sources.now()
        let current = store.replies.feeling(at: now)
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        return VStack(alignment: .leading, spacing: 8) {
            layout {
                if CapacitySignals.enabled {
                    feeling("ぐったり", face: "face_sad", isOn: current?.level == .exhausted, reply: .exhausted(at: now))
                }
                feeling("疲れた", face: "face_sleepy", isOn: current?.level == .tired, reply: .tired(at: now))
                feeling("ふつう", face: "face_neutral", isOn: current == .usual, reply: .usual)
                feeling("元気", face: "face_smile", isOn: current == .good, reply: .good)
            }
            .dimmedWhenDisabled(store.replies.held != nil)
            if let note = store.replies.note {
                Text(note).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
            }
        }
    }

    private func feeling(_ title: String, face: String, isOn: Bool, reply: DayReplies.Feeling) -> some View {
        Button { Task { await store.feel(reply) } } label: {
            VStack(spacing: 4) {
                Image(face).resizable().scaledToFit().frame(width: 48, height: 48).accessibilityHidden(true)
                Text(title).font(.subheadline.weight(.semibold))
            }
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
            .overlay(RoundedRectangle(cornerRadius: Theme.buttonRadius).stroke(isOn ? Theme.action : Theme.line))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(isOn ? .isSelected : [])
    }
}
