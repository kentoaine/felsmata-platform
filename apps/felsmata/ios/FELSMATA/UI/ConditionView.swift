import SwiftUI

struct ConditionView: View {
    @Environment(Store.self) private var store
    @State private var shown = false
    @State private var detail: Metric?

    private var badge: (text: String, symbol: String, color: Color) {
        switch store.condition?.level {
        case "good": ("余裕あり", "checkmark", Theme.action)
        case "steady": ("いつもどおり", "equal", Theme.blue)
        case "low": ("余裕は少なめ", "arrow.down", Theme.lavender)
        default: ("記録を待っています", "hourglass", Theme.text3)
        }
    }

    var body: some View {
        let score = store.condition?.score
        let week = MetricBuilder.week(from: store.metrics)
        let parts = MetricBuilder.metrics(from: store.metrics, condition: store.condition, openTaskCount: store.openTasks.count)
        ScrollView {
            VStack(spacing: 12) {
                ScreenHeader(title: "コンディション")

                VStack(spacing: 0) {
                    ZStack(alignment: .bottom) {
                        arc(1).stroke(Theme.surface2, style: StrokeStyle(lineWidth: 16, lineCap: .round))
                        arc(shown ? CGFloat(score ?? 0) / 100 : 0)
                            .stroke(Theme.spectrum, style: StrokeStyle(lineWidth: 16, lineCap: .round))
                        Text(score.map(String.init) ?? "–")
                            .font(.system(size: 64, weight: .bold))
                            .monospacedDigit()
                            .offset(y: 14)
                    }
                    .frame(width: 224, height: 120)
                    .padding(.top, 8)

                    Label(badge.text, systemImage: badge.symbol)
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(badge.color)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                        .background(badge.color.opacity(0.16), in: Capsule())
                        .padding(.top, 26)

                    Text(store.condition?.headline ?? "睡眠・回復・予定からみた、今日の余裕の目安。")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(.white)
                        .multilineTextAlignment(.center)
                        .padding(.top, 10)
                    if store.condition?.scheduleOnly == true {
                        Text("睡眠と回復はまだ比べられないため、予定だけからの目安")
                            .font(.system(size: 12, weight: .medium))
                            .foregroundStyle(Theme.text3)
                            .multilineTextAlignment(.center)
                            .padding(.top, 4)
                    }

                    HStack(alignment: .bottom, spacing: 8) {
                        ForEach(Array(week.enumerated()), id: \.offset) { index, item in
                            let isToday = index == week.count - 1
                            VStack(spacing: 6) {
                                Text(item.value.map(String.init) ?? "–")
                                    .font(.system(size: 12, weight: .bold))
                                    .monospacedDigit()
                                    .foregroundStyle(isToday ? .white : Theme.text2)
                                RoundedRectangle(cornerRadius: 7)
                                    .fill(isToday ? AnyShapeStyle(LinearGradient(colors: [Theme.action, Theme.lavender], startPoint: .top, endPoint: .bottom))
                                          : AnyShapeStyle(Theme.track))
                                    .frame(width: 26, height: max(4, CGFloat(item.value ?? 0) * 1.1))
                                Text(item.day)
                                    .font(.system(size: 12, weight: .semibold))
                                    .foregroundStyle(isToday ? .white : Theme.text2)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                    .padding(.top, 22)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("1週間の推移。今日は\(score.map(String.init) ?? "記録なし")")
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 20)
                .frame(maxWidth: .infinity)
                .card()

                VStack(spacing: 0) {
                    ForEach(Array(parts.enumerated()), id: \.element.id) { index, part in
                        if index > 0 { Divider().overlay(Theme.line) }
                        Button {
                            detail = part
                        } label: {
                        HStack(spacing: 12) {
                            Image(systemName: part.symbol)
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(part.color)
                                .frame(width: 36, height: 36)
                                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10))
                            VStack(spacing: 8) {
                                HStack(spacing: 3) {
                                    Text(part.id).font(.system(size: 15, weight: .semibold))
                                        .foregroundStyle(Theme.text2)
                                    Spacer()
                                    if let axis = part.axis, let word = axis.word {
                                        AxisWordChip(word: word, band: axis.band)
                                    }
                                }
                                if let message = part.axis?.pendingMessage {
                                    Text(message)
                                        .font(.footnote)
                                        .foregroundStyle(Theme.text2)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                } else {
                                    ProgressView(value: Double(part.score ?? 0), total: 100)
                                        .tint(part.color)
                                    if let basis = part.axis?.basis {
                                        Text(basis)
                                            .font(.footnote)
                                            .foregroundStyle(Theme.text3)
                                            .lineLimit(2)
                                            .frame(maxWidth: .infinity, alignment: .leading)
                                    }
                                }
                            }
                            Text(part.score.map(String.init) ?? "–")
                                .font(.system(size: 22, weight: .bold))
                                .monospacedDigit()
                                .frame(width: 44, alignment: .trailing)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.text3)
                        }
                        .frame(minHeight: 68)
                        .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityElement(children: .combine)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 4)
                .card()
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 24)
        }
        .scrollIndicators(.hidden)
        .refreshable { await store.refreshDay() }
        .screenBackground()
        .sheet(item: $detail) { metric in
            MetricDetailView(metric: metric)
        }
        .onAppear {
            withAnimation(.easeOut(duration: 0.4)) { shown = true }
        }
    }

    private func arc(_ fraction: CGFloat) -> some Shape {
        HalfArc().trim(from: 0, to: fraction)
    }
}

private struct HalfArc: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        let radius = min(rect.width / 2, rect.height) - 8
        path.addArc(center: CGPoint(x: rect.midX, y: rect.maxY), radius: radius,
                    startAngle: .degrees(180), endAngle: .degrees(360), clockwise: false)
        return path
    }
}

/// 軸の段階の言葉。余裕がある側は行動色、少ない側はラベンダー。赤やオレンジは使わない。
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
            .font(.system(size: 13, weight: .bold))
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .frame(height: 24)
            .background(color.opacity(0.16), in: Capsule())
    }
}
