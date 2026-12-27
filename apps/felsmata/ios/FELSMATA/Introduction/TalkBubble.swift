import SwiftUI

struct TalkBubble: View {
    let line: TalkLine
    let kind: AgentKind
    let source: String
    let speaking: Bool
    let choices: [UUID: Bool]
    let canAnswer: Bool
    let answer: (Introduction.Item, Bool) -> Void

    var body: some View {
        switch line.content {
        case .ask(let text), .followUp(_, let text): ask(text)
        case .answers(let items): reply(items)
        case .tasks(let items): ProjectList(items, project: \.project, row: row).dimmedWhenDisabled(!canAnswer)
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

    private func reply(_ items: [Introduction.Item]) -> some View {
        VStack(alignment: .trailing, spacing: 8) {
            HStack(spacing: 8) {
                VStack(alignment: .trailing, spacing: 4) {
                    Text(verbatim: "\(source) から").font(.caption).foregroundStyle(Theme.text2)
                    if items.isEmpty {
                        Text("わからない").foregroundStyle(Theme.text2)
                    } else if line.question == .tasks {
                        Label("\(items.count)", systemImage: "checklist")
                            .font(.title3.bold()).monospacedDigit()
                            .accessibilityLabel("用件、\(items.count)件")
                    }
                }
                AgentAvatar(kind: kind, speaking: speaking)
            }
            .accessibilityElement(children: .combine)
            if line.question != .tasks, !items.isEmpty {
                VStack(spacing: 0) {
                    ForEach(items) { item in
                        if item.id != items.first?.id { Divider().overlay(Theme.line) }
                        row(item)
                    }
                }
                .padding(.leading, 16)
                .padding(.trailing, 8)
                .card()
                .dimmedWhenDisabled(!canAnswer)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
    }

    private func row(_ item: Introduction.Item) -> TalkItemRow {
        TalkItemRow(item: item, isTask: line.question == .tasks, choice: choices[item.id]) { answer(item, $0) }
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
