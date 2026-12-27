import SwiftUI

/// 答えの 1 件。基礎情報は ✓ か ✗ を選び、用件は見送りだけを選べる。
struct TalkItemRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var showsEvidence = false
    let item: Introduction.Item
    let isTask: Bool
    let choice: Bool?
    let answer: (Bool) -> Void

    private var state: Introduction.Item.Answer { choice.map { $0 ? .accepted : .declined } ?? item.answer }
    private var inferred: Bool { item.basis == .inferred }

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
        layout {
            VStack(alignment: .leading, spacing: 4) {
                Text(verbatim: item.text)
                    .font(.subheadline.weight(.semibold))
                    .fixedSize(horizontal: false, vertical: true)
                if isTask { due }
                if inferred || item.evidence != nil { evidence }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(state == .declined ? Theme.disabledOpacity : 1)
            .contentShape(Rectangle())
            .onTapGesture { showsEvidence.toggle() }
            .accessibilityElement(children: .combine)
            controls
        }
        .padding(.vertical, 8)
        .frame(minHeight: 60)
    }

    private var due: some View {
        let day = item.dueOn.flatMap(Self.day)
        return Label(day ?? "？", systemImage: "calendar")
            .font(.footnote).monospacedDigit()
            .foregroundStyle(day == nil ? Theme.text2 : Color.primary)
            .accessibilityLabel(day.map { "締切、\($0)" } ?? "締切は分かっていません")
    }

    private var evidence: some View {
        Label(item.evidence ?? "推測", systemImage: inferred ? "sparkle.magnifyingglass" : "quote.opening")
            .font(.footnote).foregroundStyle(Theme.text2)
            .lineLimit(showsEvidence ? nil : 1)
            .accessibilityLabel((inferred ? "推測。" : "本人の話から。") + (item.evidence ?? ""))
    }

    @ViewBuilder private var controls: some View {
        if state == .pending {
            HStack(spacing: 8) {
                RoundButton(symbol: "xmark", label: "\(isTask ? "見送る" : "ちがう")、\(item.text)", size: 44) { answer(false) }
                    .accessibilityIdentifier("introduction-decline")
                if !isTask {
                    RoundButton(symbol: "checkmark", label: "反映する、\(item.text)", size: 44, background: Theme.fill, foreground: .white) {
                        answer(true)
                    }
                    .accessibilityIdentifier("introduction-accept")
                }
            }
        } else {
            Image(systemName: state.kept ? "checkmark.circle.fill" : "xmark.circle")
                .font(.title3)
                .foregroundStyle(state.kept ? Theme.action : Theme.text2)
                .frame(width: 44, height: 44)
                .accessibilityLabel(result)
        }
    }

    private var result: String {
        switch state {
        case .declined: isTask ? "見送り" : "使わない"
        case .exists: "もうある"
        case .accepted, .pending: "反映"
        }
    }

    private static func day(_ text: String) -> String? {
        Timestamp.date(day: text, calendar: Timestamp.planCalendar)?.formatted(
            Date.FormatStyle(locale: Locale(identifier: "ja_JP"), timeZone: Timestamp.planCalendar.timeZone).month().day().weekday())
    }
}
