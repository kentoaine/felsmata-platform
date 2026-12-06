import SwiftUI

struct ConditionView: View {
    private let score = 87
    private let week: [(day: String, value: Int)] = [
        ("月", 62), ("火", 70), ("水", 55), ("木", 78), ("金", 66), ("土", 81), ("日", 87),
    ]
    private let parts: [(symbol: String, name: String, value: Int, note: String, up: Bool)] = [
        ("bed.double", "睡眠", 73, "38分", true),
        ("waveform.path.ecg", "回復", 95, "", true),
        ("calendar", "予定", 95, "空き 7:27", false),
    ]
    @State private var shown = false

    var body: some View {
        ScrollView {
            VStack(spacing: 12) {
                ScreenHeader(title: "コンディション")

                VStack(spacing: 0) {
                    ZStack(alignment: .bottom) {
                        arc(1).stroke(Theme.surface2, style: StrokeStyle(lineWidth: 16, lineCap: .round))
                        arc(shown ? CGFloat(score) / 100 : 0)
                            .stroke(Theme.action, style: StrokeStyle(lineWidth: 16, lineCap: .round))
                        VStack(spacing: 0) {
                            Image("face_smile")
                                .resizable()
                                .scaledToFit()
                                .frame(width: 64, height: 64)
                                .accessibilityHidden(true)
                            Text("\(score)")
                                .font(.system(size: 58, weight: .bold))
                                .monospacedDigit()
                        }
                        .offset(y: 12)
                    }
                    .frame(width: 224, height: 120)
                    .padding(.top, 8)

                    Label("余裕あり", systemImage: "checkmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Theme.action)
                        .padding(.horizontal, 12)
                        .frame(height: 28)
                        .background(Theme.action.opacity(0.16), in: Capsule())
                        .padding(.top, 26)

                    HStack(alignment: .bottom, spacing: 8) {
                        ForEach(Array(week.enumerated()), id: \.offset) { index, item in
                            let isToday = index == week.count - 1
                            VStack(spacing: 6) {
                                RoundedRectangle(cornerRadius: 6)
                                    .fill(isToday ? Theme.action : Theme.surface2)
                                    .frame(width: 22, height: CGFloat(item.value) * 0.5)
                                Text(item.day)
                                    .font(.system(size: 11, weight: .semibold))
                                    .foregroundStyle(isToday ? .white : Theme.text3)
                            }
                            .frame(maxWidth: .infinity)
                        }
                    }
                    .padding(.top, 20)
                    .accessibilityHidden(true)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 20)
                .frame(maxWidth: .infinity)
                .card()

                VStack(spacing: 0) {
                    ForEach(Array(parts.enumerated()), id: \.offset) { index, part in
                        if index > 0 { Divider().overlay(Theme.line) }
                        HStack(spacing: 12) {
                            Image(systemName: part.symbol)
                                .font(.system(size: 16, weight: .semibold))
                                .foregroundStyle(Theme.lavender)
                                .frame(width: 36, height: 36)
                                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 10))
                            VStack(spacing: 8) {
                                HStack(spacing: 3) {
                                    Text(part.name).font(.system(size: 15, weight: .semibold))
                                    Spacer()
                                    if part.up {
                                        Image(systemName: "arrow.up").font(.system(size: 11, weight: .bold))
                                    }
                                    Text(part.note).font(.system(size: 13, weight: .semibold)).monospacedDigit()
                                }
                                .foregroundStyle(Theme.text2)
                                ProgressView(value: Double(part.value), total: 100)
                                    .tint(Theme.action)
                            }
                            Text("\(part.value)")
                                .font(.system(size: 22, weight: .bold))
                                .monospacedDigit()
                                .frame(width: 44, alignment: .trailing)
                        }
                        .frame(height: 68)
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
        .screenBackground()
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
