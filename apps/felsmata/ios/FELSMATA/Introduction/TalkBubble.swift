import SwiftUI

struct TalkBubble: View {
    @State private var showsEvidence = false
    let line: TalkLine
    let kind: AgentKind
    let source: String
    let speaking: Bool
    let choice: Bool?
    let canAnswer: Bool
    let answer: (Introduction.Item, Bool) -> Void

    var body: some View {
        switch line.content {
        case .ask(let text): ask(text)
        case .unknown: reply { Text("わからない").foregroundStyle(Theme.text2) }
        case .item(let item): candidate(item)
        }
    }

    private func ask(_ text: String) -> some View {
        HStack(alignment: .top, spacing: 8) {
            OwlAvatar(face: "face_think", speaking: speaking)
            Text(verbatim: text)
                .font(.body.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .background(Theme.surface2, in: UnevenRoundedRectangle(
                    topLeadingRadius: 4, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 16))
            Spacer(minLength: 32)
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    private static let tail = UnevenRoundedRectangle(
        topLeadingRadius: 16, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 4)

    private func reply(declined: Bool = false, @ViewBuilder content: () -> some View) -> some View {
        HStack(alignment: .top, spacing: 8) {
            Spacer(minLength: 32)
            VStack(alignment: .trailing, spacing: 4) {
                if line.leads { Text(verbatim: "\(source) から").font(.caption).foregroundStyle(Theme.text2) }
                content()
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12)
                    .background(Theme.surface, in: Self.tail)
                    .overlay(Self.tail.stroke(Theme.line))
                    .opacity(declined ? Theme.disabledOpacity : 1)
            }
            AgentAvatar(kind: kind, speaking: speaking)
        }
        .accessibilityElement(children: .combine)
    }

    private func candidate(_ item: Introduction.Item) -> some View {
        let state = choice.map { $0 ? Introduction.Item.Answer.accepted : .declined } ?? item.answer
        return VStack(alignment: .trailing, spacing: 8) {
            reply(declined: state == .declined) {
                VStack(alignment: .leading, spacing: 8) {
                    Text(verbatim: item.text).font(.body.weight(.semibold))
                    if let due = item.dueOn.flatMap(Self.day) {
                        Label(due, systemImage: "calendar").font(.subheadline).monospacedDigit()
                            .accessibilityLabel("締切、\(due)")
                    }
                    Label(item.evidence ?? (item.basis == .inferred ? "推測" : "本人の話から"),
                          systemImage: item.basis == .inferred ? "sparkle.magnifyingglass" : "quote.opening")
                        .font(.footnote).foregroundStyle(Theme.text2)
                        .lineLimit(showsEvidence ? nil : 1)
                        .accessibilityLabel((item.basis == .inferred ? "推測。" : "本人の話から。") + (item.evidence ?? ""))
                }
            }
            .onTapGesture { showsEvidence.toggle() }
            HStack(spacing: 16) {
                if state == .pending {
                    RoundButton(symbol: "xmark", label: "ちがう、\(item.text)", size: 48) { answer(item, false) }
                        .accessibilityIdentifier("introduction-decline")
                    RoundButton(symbol: "checkmark", label: "反映する、\(item.text)", size: 48, background: Theme.fill, foreground: .white) {
                        answer(item, true)
                    }
                    .accessibilityRemoveTraits(.isSelected)
                    .accessibilityIdentifier("introduction-accept")
                } else {
                    Label(Self.result(state, of: line.question), systemImage: state.kept ? "checkmark.circle.fill" : "xmark.circle")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(state.kept ? Theme.action : Theme.text2)
                }
            }
            .dimmedWhenDisabled(!canAnswer)
            .padding(.trailing, 64)
        }
    }

    private static func result(_ answer: Introduction.Item.Answer, of question: Introduction.Question) -> String {
        switch answer {
        case .declined: "使わない"
        case .exists: "もうある"
        case .accepted, .pending: question == .tasks ? "タスクに追加" : "反映"
        }
    }

    private static func day(_ text: String) -> String? {
        Timestamp.date(day: text, calendar: Timestamp.planCalendar)?.formatted(
            Date.FormatStyle(locale: Locale(identifier: "ja_JP"), timeZone: Timestamp.planCalendar.timeZone).month().day().weekday())
    }
}

/// 相手の答えを待つあいだの点。
struct TypingBubble: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var lifted = false
    let kind: AgentKind

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            Spacer(minLength: 32)
            HStack(spacing: 6) {
                ForEach(0..<3, id: \.self) { index in
                    Circle().fill(Theme.text2).frame(width: 7, height: 7)
                        .offset(y: lifted ? -3 : 2)
                        .animation(reduceMotion ? nil : .easeInOut(duration: 0.5).repeatForever().delay(Double(index) * 0.15), value: lifted)
                }
            }
            .padding(.horizontal, 16).frame(height: 44)
            .background(Theme.surface, in: Capsule())
            AgentAvatar(kind: kind)
        }
        .onAppear { lifted = true }
        .accessibilityElement()
        .accessibilityLabel("返事を待っています")
    }
}
