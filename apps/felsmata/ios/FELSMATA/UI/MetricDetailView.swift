import Charts
import SwiftUI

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

/// 期間が長いほど、何日かぶんを平均して 1 点にまとめる。帯は直近 10 点の平均 ± ばらつき。
private func chartPoints(for series: MetricSeries, period: Period, now: Date = .now) -> [ChartPoint] {
    let calendar = Calendar.current
    let today = calendar.startOfDay(for: now)
    let bucket = period.days / 30
    var sums: [Int: (total: Double, count: Int)] = [:]
    for item in series.values {
        let age = calendar.dateComponents([.day], from: item.date, to: today).day ?? 0
        guard age >= 0, age < period.days else { continue }
        let slot = age / bucket
        sums[slot, default: (0, 0)].total += item.value
        sums[slot, default: (0, 0)].count += 1
    }
    let ordered = sums.sorted { $0.key > $1.key }.map { (slot: $0.key, value: $0.value.total / Double($0.value.count)) }
    return ordered.indices.map { index in
        let window = ordered[max(0, index - 9)...index].map(\.value)
        let mean = window.reduce(0, +) / Double(window.count)
        let variance = window.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(window.count)
        let half = max(variance.squareRoot(), abs(mean) * 0.05)
        return ChartPoint(id: index,
                          date: calendar.date(byAdding: .day, value: -ordered[index].slot * bucket, to: today) ?? today,
                          value: ordered[index].value, low: mean - half, high: mean + half)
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
        _seriesID = State(initialValue: metric.series.first?.id ?? "")
    }

    private var series: MetricSeries {
        metric.series.first { $0.id == seriesID } ?? metric.series.first
            ?? MetricSeries(id: "", unit: "", about: "", values: [])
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
                    if let axis = metric.axis {
                        today(axis)
                    }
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

                    if points.isEmpty {
                        Label("まだ記録がありません", systemImage: "hourglass")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text3)
                            .frame(maxWidth: .infinity, minHeight: 250)
                    } else {
                        chart(points, selected: selected, average: average)
                            .frame(height: 250)
                            .padding(.top, 18)
                    }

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

    /// 今日の段階と、何と比べてそう言えるか。
    private func today(_ axis: ConditionAxis) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("今日")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text3)
                if let word = axis.word {
                    AxisWordChip(word: word, band: axis.band)
                }
            }
            Text(axis.basis ?? axis.pendingMessage ?? "")
                .font(.system(size: 15, weight: .semibold))
                .foregroundStyle(Theme.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface2, in: RoundedRectangle(cornerRadius: 16))
        .accessibilityElement(children: .combine)
        .padding(.top, 8)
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
