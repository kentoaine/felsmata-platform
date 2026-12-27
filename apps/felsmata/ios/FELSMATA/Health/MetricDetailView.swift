import Charts
import SwiftUI

struct MetricDetailView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var seriesID: String?
    let metric: Metric
    let now: Date

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    today
                    if let series = metric.series.first(where: { $0.id == seriesID }) ?? metric.series.first {
                        if metric.series.count > 1 { selector(selected: series.id) }
                        MetricHistory(axis: metric.axis, series: series, now: now)
                    } else {
                        Label("まだ記録がありません", systemImage: "hourglass")
                            .foregroundStyle(Theme.text2)
                            .frame(maxWidth: .infinity, minHeight: 120)
                    }
                    if !metric.segments.isEmpty { segments }
                    tiles
                    Text("過ごし方を決めるための目安です。")
                        .font(.footnote)
                        .foregroundStyle(Theme.text2)
                }
                .padding(20)
                .privacySensitive()
            }
            .scrollIndicators(.hidden)
            .screenBackground()
            .navigationTitle(metric.axis.title)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("閉じる", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .environment(\.locale, Locale(identifier: "ja_JP"))
    }

    private var today: some View {
        let axis = metric.axis
        return VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 8) {
                Text("今日").font(.subheadline.weight(.semibold))
                if let word = axis.word { AxisWordChip(word: word, band: axis.band) }
            }
            if let basis = axis.basis ?? axis.pendingMessage {
                Text(basis).font(.subheadline).foregroundStyle(Theme.text2)
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .card()
        .accessibilityElement(children: .combine)
    }

    private func selector(selected: String) -> some View {
        ScrollView(.horizontal) {
            HStack(spacing: 8) {
                ForEach(metric.series) { item in
                    Button { seriesID = item.id } label: {
                        Text(item.id)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(item.id == selected ? Color.primary : Theme.text2)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(item.id == selected ? metric.axis.color.opacity(0.24) : Theme.surface2, in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(item.id == selected ? .isSelected : [])
                }
            }
        }
        .scrollIndicators(.hidden)
    }

    private var columns: AnyLayout {
        typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8)) : AnyLayout(HStackLayout(spacing: 8))
    }

    private var segments: some View {
        VStack(spacing: 12) {
            GeometryReader { proxy in
                HStack(spacing: 4) {
                    ForEach(metric.segments) { segment in
                        RoundedRectangle(cornerRadius: 8)
                            .fill(segment.color)
                            .frame(width: max(0, proxy.size.width - 4 * CGFloat(metric.segments.count - 1)) * segment.fraction)
                    }
                }
            }
            .frame(height: 16)
            .accessibilityHidden(true)
            columns {
                ForEach(metric.segments) { segment in
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 4) {
                            Circle().fill(segment.color).frame(width: 8, height: 8)
                            Text(segment.name).font(.caption.weight(.semibold)).foregroundStyle(Theme.text2)
                        }
                        Text(segment.value).font(.headline).monospacedDigit()
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityElement(children: .combine)
                }
            }
        }
    }

    private var tiles: some View {
        columns {
            ForEach(metric.tiles) { tile in
                VStack(spacing: 4) {
                    Image(systemName: tile.symbol).foregroundStyle(metric.axis.color).accessibilityHidden(true)
                    Text(tile.value).font(.title3.bold()).monospacedDigit()
                    Text(tile.name).font(.caption.weight(.semibold)).foregroundStyle(Theme.text2)
                }
                .padding(8)
                .frame(maxWidth: .infinity)
                .background(Theme.surface2, in: RoundedRectangle(cornerRadius: Theme.buttonRadius))
                .accessibilityElement(children: .ignore)
                .accessibilityLabel(tile.name)
                .accessibilityValue(tile.value == "–" ? "記録なし" : tile.value)
            }
        }
    }
}

private struct MetricHistory: View {
    private typealias Period = MetricChart.Period
    private typealias ChartPoint = MetricChart.Point

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var period: Period = .d30
    @State private var selectedDate: Date?
    let axis: ConditionAxis
    let series: MetricSeries
    let now: Date

    var body: some View {
        let data = MetricChart(values: series.values, period: period, now: now)
        VStack(alignment: .leading, spacing: 12) {
            if let selected = selectedPoint(in: data.points) {
                header(selected)
                Text(series.about)
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
                    .fixedSize(horizontal: false, vertical: true)
                let average = data.points.reduce(0) { $0 + $1.value } / Double(data.points.count)
                chart(data, selected: selected, average: average)
                    .frame(height: 250)
                if !data.bands.isEmpty {
                    Text("色の帯は、直前の2週間でよくあった範囲")
                        .font(.caption)
                        .foregroundStyle(Theme.text2)
                }
            } else {
                Text("この期間の記録はありません").foregroundStyle(Theme.text2)
            }
            Picker("期間", selection: $period) {
                ForEach(Period.allCases, id: \.self) { Text($0.rawValue) }
            }
            .pickerStyle(.segmented)
        }
        .onChange(of: period) { selectedDate = nil }
        .onChange(of: series.id) { selectedDate = nil }
    }

    private func header(_ point: ChartPoint) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
            : AnyLayout(HStackLayout(alignment: .bottom, spacing: 8))
        return layout {
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text(series.text(point.value)).font(.largeTitle.bold())
                    Text(series.unit).font(.headline)
                }
                Text(point.date, format: .dateTime.month().day().weekday())
                    .font(.subheadline)
                    .foregroundStyle(Theme.text2)
            }
            if !typeSize.isAccessibilitySize { Spacer(minLength: 0) }
            if let comparison = point.comparison(in: period, unit: series.unit) {
                let range = comparison.range
                VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 4) {
                    Text(comparison.label)
                        .font(.subheadline.bold())
                        .foregroundStyle(range.contains(point.value) ? Theme.action : Theme.text2)
                    Text("\(series.text(range.lowerBound)) 〜 \(series.text(range.upperBound))")
                        .font(.subheadline.weight(.semibold))
                }
            }
        }
        .monospacedDigit()
    }

    private func chart(_ data: MetricChart, selected: ChartPoint, average: Double) -> some View {
        let low = data.points.map { min($0.range?.lowerBound ?? $0.value, $0.value) }.min() ?? 0
        let high = data.points.map { max($0.range?.upperBound ?? $0.value, $0.value) }.max() ?? 1
        let pad = high == low ? max(abs(high) * 0.05, 1) : (high - low) * 0.12

        return Chart {
            ForEach(data.bands.indices, id: \.self) { index in
                band(data.bands[index], index: index)
                    .foregroundStyle(axis.color.opacity(0.2))
            }
            ForEach(data.points) { point in
                LineMark(x: .value("日", point.date), y: .value("値", point.value))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2.5, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(axis.color)
            }
            RuleMark(y: .value("平均", average))
                .lineStyle(StrokeStyle(lineWidth: 1.5, lineCap: .round, dash: [1, 5]))
                .foregroundStyle(axis.color)
                .annotation(position: .overlay, alignment: data.points.count == 1 ? .leading : .center) {
                    Text("平均 \(series.text(average))")
                        .font(.system(size: 12, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                        .padding(.horizontal, 8)
                        .frame(height: 22)
                        .background(Theme.surface2, in: Capsule())
                }
            RuleMark(x: .value("日", selected.date))
                .lineStyle(StrokeStyle(lineWidth: 1))
                .foregroundStyle(Theme.text2.opacity(0.5))
            PointMark(x: .value("日", selected.date), y: .value("値", selected.value))
                .symbolSize(170)
                .foregroundStyle(.primary)
            PointMark(x: .value("日", selected.date), y: .value("値", selected.value))
                .symbolSize(60)
                .foregroundStyle(Theme.surface)
        }
        .chartYScale(domain: (low - pad)...(high + pad))
        .chartXSelection(value: $selectedDate)
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) {
                AxisValueLabel(format: .dateTime.month(.defaultDigits).day(), collisionResolution: .greedy)
                    .foregroundStyle(Theme.text2)
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) {
                AxisGridLine().foregroundStyle(Theme.line)
                AxisValueLabel().foregroundStyle(Theme.text2)
            }
        }
        .accessibilityLabel("\(axis.title)・\(series.id)の推移")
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
