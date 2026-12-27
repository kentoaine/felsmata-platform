import SwiftUI

struct ConditionView: View {
    @Environment(Store.self) private var store
    @State private var detail: Metric?

    var body: some View {
        let now = store.sources.now()
        let display = MetricBuilder(store.metrics, condition: store.condition, now: now)
        ScrollView {
            VStack(spacing: 12) {
                HStack {
                    Text("コンディション").font(.title.bold()).accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 4)
                    SettingsButton()
                }
                VStack(spacing: 16) {
                    ConditionGauge(condition: display.condition)
                    WeekBars(week: display.week)
                }
                .padding(16)
                .frame(maxWidth: .infinity)
                .card()

                CapacityStrip()

                VStack(spacing: 0) {
                    ForEach(display.axes, id: \.kind) { axis in
                        if axis.kind != .sleep { Divider().overlay(Theme.line) }
                        Button {
                            detail = display.detail(for: axis, openTaskCount: store.openTasks.count)
                        } label: {
                            MetricRow(axis: axis)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(axis.title)
                        .accessibilityValue(axis.reading)
                        .accessibilityHint("詳細を開く")
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
                .card()
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
            .privacySensitive()
        }
        .scrollIndicators(.hidden)
        .refreshable { await store.refreshDay() }
        .screenBackground()
        .sheet(item: $detail) { metric in
            MetricDetailView(metric: metric, now: now)
        }
    }
}

private struct ConditionGauge: View {
    let condition: ConditionEstimate?

    private var badge: (text: String, symbol: String, color: Color)? {
        switch condition?.level {
        case "good": ("余裕あり", "checkmark", Theme.action)
        case "steady": ("いつもどおり", "equal", Theme.blue)
        case "low": ("余裕は少なめ", "arrow.down", Theme.lavender)
        default: nil
        }
    }

    var body: some View {
        let score = condition?.score
        VStack(spacing: 12) {
            ZStack(alignment: .bottom) {
                let stroke = StrokeStyle(lineWidth: 16, lineCap: .round)
                HalfArc().stroke(Theme.ring, style: stroke)
                if let score, score > 0 {
                    HalfArc().trim(from: 0, to: CGFloat(score) / 100)
                        .stroke(Theme.spectrum, style: stroke)
                }
                Text(score.map(String.init) ?? "–")
                    .font(.system(size: 64, weight: .bold))
                    .monospacedDigit()
            }
            .frame(maxWidth: 224)
            .frame(height: 120)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("今日のコンディションの目安")
            .accessibilityValue(score.map { "100点満点中\($0)点" } ?? "データなし")

            if score != nil, let badge {
                Label(badge.text, systemImage: badge.symbol)
                    .font(.subheadline.bold())
                    .foregroundStyle(badge.color)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 4)
                    .background(badge.color.opacity(0.12), in: Capsule())
            }

            Text(score == nil ? "睡眠・回復を比べるデータがありません" : "今日のコンディションの目安")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(Theme.text2)
                .multilineTextAlignment(.center)
                .accessibilityHidden(score != nil)
        }
    }
}

private struct HalfArc: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let radius = max(0, min(rect.width / 2, rect.height) - 8)
        path.addArc(center: CGPoint(x: rect.midX, y: rect.maxY - 8), radius: radius,
                    startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
        return path
    }
}

private struct WeekBars: View {
    let week: [(day: String, value: Int?)]

    var body: some View {
        HStack(alignment: .bottom, spacing: 4) {
            ForEach(Array(week.enumerated()), id: \.offset) { index, item in
                let isToday = index == week.count - 1
                VStack(spacing: 4) {
                    Text(item.value.map(String.init) ?? "–")
                        .font(.caption.bold())
                        .monospacedDigit()
                    RoundedRectangle(cornerRadius: 8)
                        .fill(isToday ? Theme.action : Theme.track)
                        .frame(maxWidth: 26)
                        .frame(height: item.value.map { max(3, CGFloat($0)) } ?? 0)
                    Text(item.day).font(.caption.weight(.semibold))
                }
                .foregroundStyle(isToday ? Color.primary : Theme.text2)
                .lineLimit(1)
                .minimumScaleFactor(0.5)
                .frame(maxWidth: .infinity)
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(isToday ? "今日" : "\(item.day)曜日")
                .accessibilityValue(item.value.map { "\($0)点" } ?? "データなし")
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityLabel("1週間の推移")
    }
}

private extension ConditionAxis {
    var reading: String {
        guard let score, let word else { return pendingMessage ?? "記録なし" }
        return "\(score)点、\(word)"
    }
}

private struct MetricRow: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let axis: ConditionAxis

    var body: some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 8))
        HStack(spacing: 12) {
            Image(systemName: axis.symbol)
                .font(.body.weight(.semibold))
                .foregroundStyle(axis.color)
                .frame(width: 36, height: 36)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 12))
            VStack(alignment: .leading, spacing: 8) {
                layout {
                    Text(axis.title).font(.subheadline.weight(.semibold))
                    if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
                    if let word = axis.word {
                        AxisWordChip(word: word, band: axis.band)
                    } else if let pending = axis.pendingMessage {
                        Text(pending).font(.caption).foregroundStyle(Theme.text2)
                    }
                    if let score = axis.score {
                        Text(String(score)).font(.title2.bold()).monospacedDigit()
                    }
                }
                if let score = axis.score {
                    ProgressView(value: Double(score), total: 100).tint(axis.color)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Image(systemName: "chevron.right").font(.caption.bold()).foregroundStyle(Theme.text2)
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 8)
        .frame(minHeight: 68)
        .contentShape(Rectangle())
    }
}

struct AxisWordChip: View {
    let word: String
    let band: AxisBand?

    private var color: Color {
        switch band {
        case .high: Theme.action
        case .low: Theme.lavender
        default: Theme.text2
        }
    }

    var body: some View {
        Text(word)
            .font(.caption.bold())
            .foregroundStyle(color)
            .padding(.horizontal, 8)
            .padding(.vertical, 4)
            .background(color.opacity(0.12), in: Capsule())
    }
}
