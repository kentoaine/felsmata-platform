import SwiftUI

extension AgentIntroduction {
    struct Dialogue {
        let source: String
        let question: String
        let answer: String
        let inferred: Bool
        let evidence: String?
        let dueOn: String?
    }

    static let topics: [String: (question: String, answer: String)] = [
        "coursework": ("授業の課題はある？", "授業課題に回答する"),
        "report": ("いま、何を書く予定？", "レポートを書く"),
        "seminar": ("ゼミの準備は何をする？", "ゼミの発表資料を作る"),
        "video_edit": ("動画の作業はある？", "YouTube動画を編集する"),
        "captions": ("動画のどこを直す？", "YouTube動画の字幕だけ直す"),
        "social_draft": ("SNSの作業はどこまで？", "SNS投稿の下書きだけ作る"),
        "student": ("ふだん、何に時間を使ってる？", "学業に取り組んでいる"),
        "research": ("いま、力を入れていることは？", "研究に取り組んでいる"),
        "creator": ("どんな制作をしてる？", "動画制作やSNS運用に携わっている"),
        "outline_first": ("文章は何から書き始める？", "見出しを決めてから本文を書く"),
        "supplied_media": ("素材の準備も担当してる？", "支給素材の編集だけを担当する"),
        "small_steps": ("作業はどう進めたい？", "作業を小さく分けて進めたい"),
        "morning": ("集中しやすい時間は？", "朝の6時から12時に集中しやすい"),
        "evening": ("集中しやすい時間は？", "夜の18時から22時に集中しやすい"),
    ]

    func dialogue(for item: Item, client: String) -> Dialogue {
        if let detail = item.detail {
            let label = sourceLabel?.trimmingCharacters(in: .whitespacesAndNewlines)
            return Dialogue(source: label.flatMap { $0.isEmpty ? nil : $0 } ?? client,
                            question: detail.question, answer: item.text, inferred: item.basis == .inferred,
                            evidence: detail.evidence, dueOn: item.dueOn)
        }
        let topic = Self.topics[item.topic]
        return Dialogue(source: client, question: topic?.question ?? AgentPrompts.introductionQuestion,
                        answer: topic?.answer ?? item.text, inferred: item.basis == .inferred, evidence: nil, dueOn: item.dueOn)
    }
}

struct IntroductionDialogue: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let dialogue: AgentIntroduction.Dialogue

    var body: some View {
        VStack(spacing: 16) {
            HStack(alignment: .top, spacing: 10) {
                Image("face_think").resizable().scaledToFit()
                    .frame(width: 48, height: 48)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 6) {
                    Text("FELSTUNING").font(.caption.weight(.semibold)).foregroundStyle(Theme.text2)
                    Text(verbatim: dialogue.question)
                        .font(.body.weight(.medium))
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(12)
                        .background(Theme.surface2, in: UnevenRoundedRectangle(
                            topLeadingRadius: 4, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 16))
                }
                Spacer(minLength: 0)
            }
            .accessibilityElement(children: .combine)
            HStack(alignment: .top, spacing: 10) {
                Spacer(minLength: 0)
                VStack(alignment: .trailing, spacing: 6) {
                    let layout = typeSize.isAccessibilitySize
                        ? AnyLayout(VStackLayout(alignment: .trailing, spacing: 4)) : AnyLayout(HStackLayout(spacing: 8))
                    layout {
                        Text(verbatim: dialogue.source)
                        Label(dialogue.inferred ? "推測" : "話したこと", systemImage: dialogue.inferred ? "square.dashed" : "quote.opening")
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(Theme.text2)
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: dialogue.answer).font(.headline)
                        if let due = dialogue.dueOn {
                            Label("締切 \(due)", systemImage: "calendar").font(.subheadline).monospacedDigit()
                        }
                        if let evidence = dialogue.evidence {
                            Text(verbatim: evidence).font(.footnote).foregroundStyle(Theme.text2)
                                .accessibilityLabel("根拠、\(evidence)")
                        }
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(12)
                    .background(Theme.blue.opacity(0.16), in: UnevenRoundedRectangle(
                        topLeadingRadius: 16, bottomLeadingRadius: 16, bottomTrailingRadius: 16, topTrailingRadius: 4))
                }
                agentFace
            }
            .accessibilityElement(children: .combine)
        }
        .privacySensitive()
    }

    private var agentFace: some View {
        HStack(spacing: 6) {
            Capsule().frame(width: 4, height: 10)
            Capsule().frame(width: 4, height: 10)
        }
        .foregroundStyle(Theme.action)
        .frame(width: 38, height: 30)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))
        .overlay(RoundedRectangle(cornerRadius: 12).stroke(Theme.blue, lineWidth: 1.5))
        .frame(width: 48, height: 48)
        .accessibilityHidden(true)
    }
}
