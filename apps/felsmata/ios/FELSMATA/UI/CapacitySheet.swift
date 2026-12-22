import SwiftUI

/// 日付の横に置く、余力の小さい帯。
struct CapacityStrip: View {
    @Environment(Store.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let capacity = store.capacity
        Button(action: store.showCapacity) {
            HStack(spacing: 8) {
                if !typeSize.isAccessibilitySize, let bands = capacity.decision?.bands, !bands.isEmpty {
                    CapacityBands(bands: bands, now: capacity.now).frame(width: 56, height: 16)
                }
                Text(capacity.word).lineLimit(typeSize.isAccessibilitySize ? 2 : 1).multilineTextAlignment(.leading)
                Image(systemName: "chevron.right").font(.caption2.weight(.bold)).foregroundStyle(Theme.text3)
            }
            .font(.footnote.weight(.semibold))
            .foregroundStyle(Theme.text2)
            .padding(.horizontal, 12)
            .frame(minHeight: 32)
            .background(Theme.surface, in: Capsule())
            .overlay(Capsule().stroke(Theme.line))
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("今日の余力、\(capacity.word)")
        .accessibilityHint("何を見て計画を変えたかを開く")
    }
}

/// 時間ごとの余力を、棒の高さで見せる。
private struct CapacityBands: View {
    let bands: [DayDecision.Span]
    let now: Date

    var body: some View {
        let start = now.timeIntervalSince1970 * 1000
        let visible = bands.filter { $0.end > start }.map { DayDecision.Span(start: max($0.start, start), end: $0.end, band: $0.band) }
        let total = visible.reduce(0) { $0 + $1.end - $1.start }
        GeometryReader { proxy in
            HStack(alignment: .bottom, spacing: 0) {
                ForEach(Array(visible.enumerated()), id: \.offset) { _, span in
                    UnevenRoundedRectangle(topLeadingRadius: 2, topTrailingRadius: 2)
                        .fill(span.band == 0 ? Theme.track : Theme.action)
                        .frame(width: max(0, proxy.size.width * (span.end - span.start) / max(total, 1) - 1),
                               height: proxy.size.height * [0.12, 0.4, 0.7, 1][min(max(span.band, 0), 3)])
                        .padding(.trailing, 1)
                }
            }
            .frame(maxHeight: .infinity, alignment: .bottom)
        }
        .accessibilityHidden(true)
    }
}

/// 何を見て、計画をどう変えたか。点数は出さず、くわしい記録は奥に置く。
struct CapacitySheet: View {
    @Environment(Store.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        let capacity = store.capacity
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    if let bands = capacity.decision?.bands.filter({ $0.end / 1000 > capacity.now.timeIntervalSince1970 }), let last = bands.last {
                        VStack(spacing: 8) {
                            CapacityBands(bands: bands, now: capacity.now).frame(height: 72)
                            HStack {
                                Text("いま")
                                Spacer()
                                Text(ClockTime.text(Date(timeIntervalSince1970: last.end / 1000)))
                            }
                            .font(.caption.weight(.semibold)).monospacedDigit()
                            .foregroundStyle(Theme.text2)
                        }
                        .padding(16)
                        .card()
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("余力、\(capacity.word)")
                    }
                    section("何を見たか") {
                        row("睡眠", symbol: "moon.fill", tint: Theme.lavender, value: capacity.sleepWord)
                        if let recovery = store.condition?.recovery.word {
                            row("回復", symbol: "heart.fill", tint: Theme.lavender, value: recovery)
                        }
                        if let word = capacity.feelingWord {
                            row("あなたの言葉", symbol: "bubble.left.fill", tint: Theme.lavender, value: word)
                        }
                    }
                    section("計画をどう変えたか") {
                        ForEach(capacity.changes, id: \.self) { line in
                            row(line, symbol: "slider.horizontal.3", tint: Theme.action)
                        }
                    }
                    section("いまの調子") { feelings }
                    NavigationLink {
                        ConditionView()
                    } label: {
                        ReplyLabel("くわしい記録", symbol: "waveform.path.ecg")
                    }
                    .buttonStyle(.plain)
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
                feeling("疲れた", face: "face_sleepy", isOn: store.replies.tiredAt(at: now) != nil, reply: .tired(at: now))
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
