import Charts
import SwiftUI

struct MetricDetailView: View {
    private typealias Period = MetricChart.Period
    private typealias ChartPoint = MetricChart.Point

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
        let data = MetricChart(values: series.values, period: period)
        let points = data.points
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

                    if points.isEmpty {
                        Label("まだ記録がありません", systemImage: "hourglass")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Theme.text3)
                            .frame(maxWidth: .infinity, minHeight: 250)
                    } else {
                        Text(series.about)
                            .font(.system(size: 14, weight: .medium))
                            .lineSpacing(4)
                            .foregroundStyle(Theme.text2)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 16)
                        chart(data, selected: selected, average: average)
                            .frame(height: 250)
                            .padding(.top, 18)
                        if !data.bands.isEmpty {
                            Text("色の帯は、直前の2週間でよくあった範囲")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(Theme.text2)
                                .fixedSize(horizontal: false, vertical: true)
                                .padding(.top, 8)
                        }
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
        HStack(alignment: .bottom) {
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
            if let comparison = point.comparison(in: period, unit: series.unit) {
                let range = comparison.range
                VStack(alignment: .trailing, spacing: 5) {
                    Text(comparison.label)
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(range.contains(point.value) ? Theme.action : Theme.text2)
                    HStack(spacing: 6) {
                        RoundedRectangle(cornerRadius: 3)
                            .fill(metric.color.opacity(0.35))
                            .frame(width: 14, height: 10)
                        Text("\(series.text(range.lowerBound)) – \(series.text(range.upperBound))")
                            .font(.system(size: 15, weight: .semibold))
                    }
                }
            }
        }
        .monospacedDigit()
        .padding(.top, 8)
        .animation(.easeOut(duration: 0.15), value: point.id)
    }

    private func chart(_ data: MetricChart, selected: ChartPoint?, average: Double) -> some View {
        let low = data.points.map { min($0.range?.lowerBound ?? $0.value, $0.value) }.min() ?? 0
        let high = data.points.map { max($0.range?.upperBound ?? $0.value, $0.value) }.max() ?? 1
        let pad = high == low ? max(abs(high) * 0.05, 1) : (high - low) * 0.12

        return Chart {
            ForEach(data.bands.indices, id: \.self) { index in
                band(data.bands[index], index: index)
                    .foregroundStyle(metric.color.opacity(0.2))
            }
            ForEach(data.points) { point in
                LineMark(x: .value("日", point.date), y: .value("値", point.value))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(metric.color)
            }
            RuleMark(y: .value("平均", average))
                .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [1, 5]))
                .foregroundStyle(metric.color)
                .annotation(position: .overlay, alignment: data.points.count == 1 ? .leading : .center) {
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
                AxisValueLabel(format: .dateTime.month(.defaultDigits).day(), collisionResolution: .greedy)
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

    @ChartContentBuilder
    private func band(_ points: [ChartPoint], index: Int) -> some ChartContent {
        ForEach(points) { point in
            if let range = point.range {
                let x = PlottableValue.value("日", point.date)
                let low = PlottableValue.value("下", range.lowerBound)
                let high = PlottableValue.value("上", range.upperBound)
                if points.count == 1 {
                    RectangleMark(x: x, yStart: low, yEnd: high, width: .fixed(6))
                } else {
                    AreaMark(x: x, yStart: low, yEnd: high, series: .value("区間", index))
                        .interpolationMethod(.monotone)
                }
            }
        }
    }

    private func selectedPoint(in points: [ChartPoint]) -> ChartPoint? {
        guard let selectedDate else { return points.last }
        return points.min { abs($0.date.timeIntervalSince(selectedDate)) < abs($1.date.timeIntervalSince(selectedDate)) }
    }
}
