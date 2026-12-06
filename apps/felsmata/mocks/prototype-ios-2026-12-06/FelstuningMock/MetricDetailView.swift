import Charts
import SwiftUI

struct MetricSeries: Identifiable {
    let id: String
    let unit: String
    let base: Double
    let spread: Double
    let today: Double
    var decimals = 0
    var ceiling: Double?
    let seed: UInt64
    let about: String

    func text(_ value: Double) -> String {
        String(format: "%.\(decimals)f", value)
    }
}

struct MetricSegment: Identifiable {
    let id = UUID()
    let name: String
    let value: String
    let fraction: Double
    let color: Color
}

struct MetricTile: Identifiable {
    let id = UUID()
    let symbol: String
    let value: String
    let name: String
}

struct Metric: Identifiable {
    let id: String
    let symbol: String
    let score: Int
    let note: String
    let up: Bool
    let color: Color
    let series: [MetricSeries]
    let segments: [MetricSegment]
    let tiles: [MetricTile]

    static let samples: [Metric] = [
        Metric(id: "睡眠", symbol: "bed.double", score: 73, note: "38分", up: true, color: Theme.lavender,
               series: [
                   MetricSeries(id: "スコア", unit: "", base: 68, spread: 16, today: 73, ceiling: 100, seed: 11, about: "眠りの長さと深さをまとめた目安。"),
                   MetricSeries(id: "時間", unit: "時間", base: 6.4, spread: 1.3, today: 6.3, decimals: 1, seed: 12, about: "眠っていた時間の合計。"),
                   MetricSeries(id: "深い睡眠", unit: "分", base: 68, spread: 22, today: 72, seed: 13, about: "眠りのなかで最も深い段階の長さ。"),
                   MetricSeries(id: "レム", unit: "分", base: 92, spread: 24, today: 98, seed: 14, about: "夢を見やすい段階の長さ。"),
               ],
               segments: [
                   MetricSegment(name: "浅い", value: "3:25", fraction: 0.55, color: Theme.blue),
                   MetricSegment(name: "レム", value: "1:38", fraction: 0.26, color: Theme.lavender),
                   MetricSegment(name: "深い", value: "1:12", fraction: 0.19, color: Theme.magenta),
               ],
               tiles: [
                   MetricTile(symbol: "moon", value: "0:48", name: "就寝"),
                   MetricTile(symbol: "sun.max", value: "7:03", name: "起床"),
                   MetricTile(symbol: "clock", value: "6:15", name: "合計"),
               ]),
        Metric(id: "回復", symbol: "waveform.path.ecg", score: 95, note: "", up: true, color: Theme.action,
               series: [
                   MetricSeries(id: "スコア", unit: "", base: 78, spread: 18, today: 95, ceiling: 100, seed: 21, about: "HRV と安静時心拍からみた、体の余力の目安。"),
                   MetricSeries(id: "HRV", unit: "ms", base: 57, spread: 14, today: 49.4, decimals: 1, seed: 22, about: "心拍の間隔のゆらぎ。高いほど余力がある目安で、個人差が大きい。"),
                   MetricSeries(id: "安静時心拍", unit: "bpm", base: 58, spread: 6, today: 57, seed: 23, about: "眠っている間の心拍。いつもより高い日は疲れが残っている目安。"),
                   MetricSeries(id: "呼吸", unit: "回/分", base: 14.2, spread: 1.4, today: 14.0, decimals: 1, seed: 24, about: "眠っている間の、1分あたりの呼吸の回数。"),
               ],
               segments: [],
               tiles: [
                   MetricTile(symbol: "waveform.path.ecg", value: "49", name: "HRV ms"),
                   MetricTile(symbol: "heart", value: "57", name: "心拍 bpm"),
                   MetricTile(symbol: "wind", value: "14", name: "呼吸 回/分"),
               ]),
        Metric(id: "予定", symbol: "calendar", score: 95, note: "空き 7:27", up: false, color: Theme.blue,
               series: [
                   MetricSeries(id: "スコア", unit: "", base: 70, spread: 22, today: 95, ceiling: 100, seed: 31, about: "空き時間と予定の詰まり具合からみた、余裕の目安。"),
                   MetricSeries(id: "空き", unit: "時間", base: 5.2, spread: 2.6, today: 7.5, decimals: 1, seed: 32, about: "予定とタスクを除いた、自由に使える時間。"),
                   MetricSeries(id: "固定の予定", unit: "時間", base: 5.8, spread: 2.2, today: 5.5, decimals: 1, seed: 33, about: "授業や会議など、動かせない予定の合計。"),
               ],
               segments: [
                   MetricSegment(name: "空き", value: "7:27", fraction: 0.47, color: Theme.action),
                   MetricSegment(name: "予定", value: "5:30", fraction: 0.34, color: Theme.blue),
                   MetricSegment(name: "タスク", value: "3:00", fraction: 0.19, color: Theme.lavender),
               ],
               tiles: [
                   MetricTile(symbol: "calendar", value: "3", name: "予定"),
                   MetricTile(symbol: "checkmark.square", value: "2", name: "タスク"),
                   MetricTile(symbol: "arrow.left.and.right", value: "2:30", name: "最長の空き"),
               ]),
    ]
}

private enum Period: String, CaseIterable {
    case d30 = "30日", m3 = "3か月", m6 = "6か月", y1 = "1年"

    var days: Int {
        switch self {
        case .d30: 30
        case .m3: 90
        case .m6: 180
        case .y1: 360
        }
    }
}

private struct ChartPoint: Identifiable {
    let id: Int
    let date: Date
    let value: Double
    let low: Double
    let high: Double
}

private func chartPoints(for series: MetricSeries, period: Period) -> [ChartPoint] {
    var state = series.seed
    var daily: [Double] = (0..<360).map { day in
        state = state &* 6_364_136_223_846_793_005 &+ 1_442_695_040_888_963_407
        let noise = Double(state >> 33) / Double(1 << 31) - 0.5
        let value = series.base + series.spread * (noise * 1.5 + sin(Double(day) / 11) * 0.35)
        return min(value, series.ceiling ?? value)
    }
    daily[daily.count - 1] = series.today

    let bucket = period.days / 30
    let recent = Array(daily.suffix(period.days))
    let values = stride(from: 0, to: recent.count, by: bucket).map { start in
        recent[start..<start + bucket].reduce(0, +) / Double(bucket)
    }
    let today = Calendar.current.startOfDay(for: .now)

    return values.indices.map { index in
        let window = values[max(0, index - 9)...index]
        let mean = window.reduce(0, +) / Double(window.count)
        let variance = window.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(window.count)
        let half = max(variance.squareRoot(), series.spread * 0.35)
        let offset = -(values.count - 1 - index) * bucket
        return ChartPoint(id: index,
                          date: Calendar.current.date(byAdding: .day, value: offset, to: today) ?? today,
                          value: values[index], low: mean - half, high: mean + half)
    }
}

struct MetricDetailView: View {
    let metric: Metric
    @Environment(\.dismiss) private var dismiss
    @State private var seriesID: String
    @State private var period: Period = .d30
    @State private var selectedDate: Date?

    init(metric: Metric) {
        self.metric = metric
        _seriesID = State(initialValue: metric.series[0].id)
    }

    private var series: MetricSeries {
        metric.series.first { $0.id == seriesID } ?? metric.series[0]
    }

    var body: some View {
        let points = chartPoints(for: series, period: period)
        let selected = selectedPoint(in: points)
        let average = points.reduce(0) { $0 + $1.value } / Double(max(points.count, 1))

        VStack(spacing: 0) {
            ZStack {
                Label(metric.id, systemImage: metric.symbol)
                    .font(.system(size: 17, weight: .bold))
                HStack {
                    RoundButton(symbol: "xmark", label: "閉じる", size: 40, background: Theme.surface2) { dismiss() }
                    Spacer()
                }
            }
            .padding(.top, 16)
            .padding(.bottom, 8)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let selected {
                        header(selected)
                    }

                    ScrollView(.horizontal) {
                        HStack(spacing: 8) {
                            ForEach(metric.series) { item in
                                Button {
                                    seriesID = item.id
                                    selectedDate = nil
                                } label: {
                                    Text(item.id)
                                        .font(.system(size: 14, weight: .semibold))
                                        .foregroundStyle(item.id == seriesID ? .white : Theme.text3)
                                        .padding(.horizontal, 14)
                                        .frame(height: 36)
                                        .background(item.id == seriesID ? metric.color.opacity(0.32) : Theme.surface2,
                                                    in: Capsule())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .scrollIndicators(.hidden)
                    .padding(.top, 18)

                    if let selected {
                        Text(series.about + comparison(selected))
                            .font(.system(size: 14, weight: .medium))
                            .lineSpacing(4)
                            .foregroundStyle(Theme.text2)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 16)
                    }

                    chart(points, selected: selected, average: average)
                        .frame(height: 250)
                        .padding(.top, 18)

                    Picker("期間", selection: $period) {
                        ForEach(Period.allCases, id: \.self) { Text($0.rawValue) }
                    }
                    .pickerStyle(.segmented)
                    .padding(.top, 14)
                    .onChange(of: period) { selectedDate = nil }

                    if !metric.segments.isEmpty {
                        segments.padding(.top, 26)
                    }
                    tiles.padding(.top, metric.segments.isEmpty ? 26 : 14)

                    Text("診断ではなく、過ごし方を決めるための目安です。")
                        .font(.system(size: 12, weight: .medium))
                        .foregroundStyle(Theme.text3)
                        .padding(.top, 16)
                }
                .padding(.bottom, 28)
            }
            .scrollIndicators(.hidden)
        }
        .padding(.horizontal, 20)
        .background(Theme.surface.ignoresSafeArea())
        .environment(\.locale, Locale(identifier: "ja_JP"))
    }

    private func header(_ point: ChartPoint) -> some View {
        let inRange = point.value >= point.low && point.value <= point.high
        return HStack(alignment: .bottom) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text(series.text(point.value))
                        .font(.system(size: 50, weight: .bold))
                        .contentTransition(.numericText())
                    Text(series.unit)
                        .font(.system(size: 20, weight: .bold))
                }
                Text(point.date, format: .dateTime.month().day().weekday())
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Theme.text3)
            }
            Spacer()
            VStack(alignment: .trailing, spacing: 5) {
                Text(inRange ? "いつもの範囲" : "範囲の外")
                    .font(.system(size: 14, weight: .bold))
                    .foregroundStyle(inRange ? Theme.action : Theme.text2)
                HStack(spacing: 6) {
                    RoundedRectangle(cornerRadius: 3)
                        .fill(metric.color.opacity(0.35))
                        .frame(width: 14, height: 10)
                    Text("\(series.text(point.low)) – \(series.text(point.high))")
                        .font(.system(size: 15, weight: .semibold))
                }
            }
        }
        .monospacedDigit()
        .padding(.top, 8)
        .animation(.easeOut(duration: 0.15), value: point.id)
    }

    private func chart(_ points: [ChartPoint], selected: ChartPoint?, average: Double) -> some View {
        let lows = points.map { min($0.low, $0.value) }
        let highs = points.map { max($0.high, $0.value) }
        let low = lows.min() ?? 0
        let high = highs.max() ?? 1
        let pad = (high - low) * 0.12

        return Chart {
            ForEach(points) { point in
                AreaMark(x: .value("日", point.date),
                         yStart: .value("下", point.low),
                         yEnd: .value("上", point.high))
                    .interpolationMethod(.monotone)
                    .foregroundStyle(metric.color.opacity(0.2))
            }
            ForEach(points) { point in
                LineMark(x: .value("日", point.date), y: .value("値", point.value))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(metric.color)
            }
            RuleMark(y: .value("平均", average))
                .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [1, 5]))
                .foregroundStyle(metric.color)
                .annotation(position: .overlay, alignment: .center) {
                    Text("平均 \(series.text(average))")
                        .font(.system(size: 12, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(.black)
                        .padding(.horizontal, 9)
                        .frame(height: 22)
                        .background(metric.color, in: Capsule())
                }
            if let selected {
                RuleMark(x: .value("日", selected.date))
                    .lineStyle(StrokeStyle(lineWidth: 1))
                    .foregroundStyle(Color.white.opacity(0.18))
                PointMark(x: .value("日", selected.date), y: .value("値", selected.value))
                    .symbolSize(170)
                    .foregroundStyle(.white)
                PointMark(x: .value("日", selected.date), y: .value("値", selected.value))
                    .symbolSize(60)
                    .foregroundStyle(Theme.surface)
            }
        }
        .chartYScale(domain: (low - pad)...(high + pad))
        .chartXSelection(value: $selectedDate)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) {
                AxisValueLabel(format: .dateTime.month(.defaultDigits).day())
                    .foregroundStyle(Theme.text3)
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) {
                AxisGridLine().foregroundStyle(Theme.line)
                AxisValueLabel().foregroundStyle(Theme.text3)
            }
        }
        .accessibilityLabel("\(metric.id)・\(series.id)の推移")
    }

    private var segments: some View {
        VStack(spacing: 12) {
            GeometryReader { proxy in
                HStack(spacing: 3) {
                    ForEach(metric.segments) { segment in
                        RoundedRectangle(cornerRadius: 6)
                            .fill(segment.color)
                            .frame(width: max(0, (proxy.size.width - 3 * CGFloat(metric.segments.count - 1)) * segment.fraction))
                    }
                }
            }
            .frame(height: 18)
            HStack(spacing: 0) {
                ForEach(metric.segments) { segment in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Circle().fill(segment.color).frame(width: 8, height: 8)
                            Text(segment.name)
                                .font(.system(size: 13, weight: .semibold))
                                .foregroundStyle(Theme.text2)
                        }
                        Text(segment.value)
                            .font(.system(size: 20, weight: .bold))
                            .monospacedDigit()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var tiles: some View {
        HStack(spacing: 10) {
            ForEach(metric.tiles) { tile in
                VStack(alignment: .leading, spacing: 6) {
                    Image(systemName: tile.symbol)
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(metric.color)
                    Text(tile.value)
                        .font(.system(size: 22, weight: .bold))
                        .monospacedDigit()
                    Text(tile.name)
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.text3)
                }
                .padding(14)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 16))
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func comparison(_ point: ChartPoint) -> String {
        if point.value > point.high { return "この日はいつもより高め。" }
        if point.value < point.low { return "この日はいつもより低め。" }
        return "この日はいつもの範囲。"
    }

    private func selectedPoint(in points: [ChartPoint]) -> ChartPoint? {
        guard let selectedDate else { return points.last }
        return points.min { abs($0.date.timeIntervalSince(selectedDate)) < abs($1.date.timeIntervalSince(selectedDate)) }
    }
}
