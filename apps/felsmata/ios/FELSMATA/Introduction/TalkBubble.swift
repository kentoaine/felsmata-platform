import SwiftUI

struct TalkBubble: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var expanded = false
    let line: TalkLine
    let kind: AgentKind
    let source: String
    let speaking: Bool
    let choices: [UUID: Bool]
    let canAnswer: Bool
    let answer: (Introduction.Item, Bool) -> Void

    var body: some View {
        switch line.content {
        case .ask(let text): ask(text)
        case .followUp(_, let followUp): ask(followUp.ask, arrived: followUp.state == .answered)
        case .answers(let items): reply(items)
        case .tasks(let items):
            let listed = items.filter { !$0.leftOut }
            let leftOut = items.filter(\.leftOut)
            VStack(spacing: 16) {
                if !listed.isEmpty { ProjectList(listed, project: \.project, row: row).dimmedWhenDisabled(!canAnswer) }
                if !leftOut.isEmpty { LeftOutTasks(items: leftOut) }
            }
        }
    }

    /// 深掘りの答えは最初の問いの件数に加わる。届いたことは、問いの横の印で見せる。
    private func ask(_ text: String, arrived: Bool = false) -> some View {
        HStack(alignment: .top, spacing: 8) {
            OwlAvatar(face: "face_think", speaking: speaking)
            Text(verbatim: text)
                .font(.body.weight(.medium))
                .fixedSize(horizontal: false, vertical: true)
                .padding(12)
                .background(Theme.surface2, in: UnevenRoundedRectangle(
                    topLeadingRadius: 4, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 16))
            if arrived {
                Image(systemName: "checkmark.circle.fill")
                    .foregroundStyle(Theme.action)
                    .frame(minHeight: 44)
                    .accessibilityLabel("答えが届きました")
            }
            Spacer(minLength: arrived ? 0 : 32)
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
                    } else {
                        count(items)
                    }
                }
                AgentAvatar(kind: kind, speaking: speaking)
            }
            if expanded {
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

    /// 答えの件数。押すと中身を開く。✓ か ✗ をぜんぶ付け終えたら印が付く。
    private func count(_ items: [Introduction.Item]) -> some View {
        let title = line.question.title
        let chosen = items.allSatisfy { choices[$0.id] != nil || $0.answer != .pending }
        return Button { withAnimation(reduceMotion ? nil : .easeOut(duration: 0.2)) { expanded.toggle() } } label: {
            HStack(spacing: 8) {
                Label("\(items.count)", systemImage: line.question.symbol).font(.title3.bold()).monospacedDigit()
                if chosen { Image(systemName: "checkmark.circle.fill").foregroundStyle(Theme.action) }
                Image(systemName: expanded ? "chevron.up" : "chevron.down").font(.footnote.weight(.semibold)).foregroundStyle(Theme.text2)
            }
            .padding(.horizontal, 14)
            .frame(minHeight: 44)
            .background(Theme.surface, in: Capsule())
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("\(title)、\(items.count)件\(chosen ? "、選択済み" : "")")
        .accessibilityValue(expanded ? "開いています" : "閉じています")
        .accessibilityIdentifier("introduction-answers-\(line.question.rawValue)")
    }

    private func row(_ item: Introduction.Item) -> TalkItemRow {
        TalkItemRow(item: item, isTask: line.question == .tasks, choice: choices[item.id]) { answer(item, $0) }
    }
}

/// 件数の上限を超えて、候補に入らなかった用件。通話で確かめる件数に含めないので、破線で囲んで分ける。
private struct LeftOutTasks: View {
    let items: [Introduction.Item]

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Label("候補に入らなかった　\(items.count)", systemImage: "circle.dashed")
                .font(.footnote.weight(.semibold)).monospacedDigit()
                .accessibilityAddTraits(.isHeader)
            ForEach(items) { item in
                Text(verbatim: item.text)
                    .font(.subheadline)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .foregroundStyle(Theme.text2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(16)
        .overlay(RoundedRectangle(cornerRadius: Theme.cardRadius).stroke(Theme.track, style: StrokeStyle(lineWidth: 1, dash: [5])))
        .accessibilityIdentifier("introduction-left-out")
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
