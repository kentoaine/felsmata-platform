import SwiftUI

/// 帯の1区間。長さは分数、塗りは完了した歩の割合。省略した工程は細い線にする。
struct PhaseBandSegment: Identifiable, Equatable {
    let id: UUID
    var name: String
    var minutes: Int
    var doneMinutes: Int
    var skipped: Bool

    var fraction: Double {
        minutes > 0 ? min(1, Double(doneMinutes) / Double(minutes)) : 0
    }
}

extension TaskItem {
    var phaseBands: [PhaseBandSegment] {
        phases.map { phase in
            let done = subs.filter { $0.phaseId == phase.id && $0.done }.reduce(0) { $0 + $1.minutes }
            return PhaseBandSegment(id: phase.id, name: phase.name, minutes: phase.minutes, doneMinutes: done, skipped: phase.skipped)
        }
    }
}

/// 工程ごとの帯。文字は出さず、長さと塗りだけで進み具合を伝える。
struct PhaseBandBar: View {
    static let spacing: CGFloat = 3
    static let skippedWidth: CGFloat = 2
    static let minimumWidth: CGFloat = 4

    let segments: [PhaseBandSegment]
    var height: CGFloat = 6

    var body: some View {
        GeometryReader { proxy in
            let widths = Self.widths(for: segments, in: proxy.size.width)
            HStack(spacing: Self.spacing) {
                ForEach(Array(zip(segments, widths)), id: \.0.id) { segment, width in
                    if segment.skipped {
                        Capsule().fill(Theme.pending).frame(width: width)
                    } else {
                        Capsule()
                            .fill(Theme.ring)
                            .overlay(alignment: .leading) {
                                Capsule().fill(Theme.action).frame(width: width * segment.fraction)
                            }
                            .frame(width: width)
                            .clipShape(Capsule())
                    }
                }
            }
        }
        .frame(height: height)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(Self.summary(segments))
    }

    /// 区間の幅。省略は細い線、ほかは分数に比例し、短い工程も4pt は残す。全体が幅を超えるときは比で縮める。
    static func widths(for segments: [PhaseBandSegment], in available: CGFloat) -> [CGFloat] {
        guard !segments.isEmpty else { return [] }
        let skipped = segments.filter(\.skipped).count
        let gaps = CGFloat(segments.count - 1) * spacing
        let flexible = max(0, available - gaps - CGFloat(skipped) * skippedWidth)
        let minutes = segments.filter { !$0.skipped }.reduce(0) { $0 + $1.minutes }
        let raw = segments.map { segment -> CGFloat in
            if segment.skipped { return skippedWidth }
            guard minutes > 0 else { return minimumWidth }
            return max(minimumWidth, flexible * CGFloat(segment.minutes) / CGFloat(minutes))
        }
        let total = raw.reduce(0, +)
        let limit = max(0, available - gaps)
        guard total > limit, total > 0 else { return raw }
        return raw.map { $0 * limit / total }
    }

    static func summary(_ segments: [PhaseBandSegment]) -> String {
        let active = segments.filter { !$0.skipped }
        let total = active.reduce(0) { $0 + $1.minutes }
        let done = active.reduce(0) { $0 + $1.doneMinutes }
        return "工程\(active.count)つ、全体\(total)分のうち\(done)分が完了"
    }
}

/// 工程名と分数の一覧。カードを開いたときに帯の下へ出す。
struct TaskPhasesView: View {
    let task: TaskItem

    var body: some View {
        let bands = task.phaseBands
        if !bands.isEmpty {
            VStack(alignment: .leading, spacing: 8) {
                PhaseBandBar(segments: bands, height: 8)
                ForEach(bands) { segment in
                    HStack(spacing: 8) {
                        Text(segment.name)
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(segment.skipped ? Theme.text3 : Theme.text2)
                            .strikethrough(segment.skipped)
                        Spacer(minLength: 0)
                        Text(segment.skipped ? "省略" : "\(segment.minutes)分")
                            .font(.system(size: 13, weight: .semibold))
                            .monospacedDigit()
                            .foregroundStyle(Theme.text3)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(.bottom, 8)
        }
    }
}
