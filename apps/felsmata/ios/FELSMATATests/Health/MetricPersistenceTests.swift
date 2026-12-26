import Foundation
import Testing
@testable import FELSMATA

struct MetricPersistenceTests {
    @Test func recentMeasurementsRemainInMemory() throws {
        let database = try LocalDatabase(path: nil)
        var row = DailyMetrics(day: "2026-12-17", sleepMinutes: 415, hrv: 39,
                               sleepSource: "apple/a", hrvSource: "apple/b")
        row.recentHRV = [HRVSample(end: Date(timeIntervalSince1970: 1_600_000_000), value: 54, sourceID: "b")]
        row.comparableHRV = [43, 45]
        row.sleepingHRV = 48
        row.recordSources(MetricSources())
        #expect(row.sleepSource == "apple/a")
        #expect(row.hrvSource == "apple/b")
        try database.save([row])
        #expect(row.recentHRV.count == 1)
        let saved = try #require(database.metrics().first)
        #expect(saved.recentHRV.isEmpty)
        #expect(saved.comparableHRV.isEmpty)
        #expect(saved.sleepingHRV == nil)
        #expect(saved.hrv == 39)
        #expect(saved.sleepMinutes == 415)
        #expect(saved.hrvSource == row.hrvSource)
        let encoded = try JSONSerialization.jsonObject(with: JSONEncoder().encode(row))
        let fields = try #require(encoded as? [String: Any])
        #expect(fields["recentHRV"] == nil)
        #expect(fields["comparableHRV"] == nil)
        #expect(fields["sleepingHRV"] == nil)
    }

    @Test func changingSourcesDiscardsRecentSamples() {
        var row = DailyMetrics(day: "2026-12-17", sleepSource: "apple/a", hrvSource: "apple/b")
        row.recentHRV = [HRVSample(end: Date(timeIntervalSince1970: 1_600_000_000), value: 54, sourceID: "b")]
        var sources = MetricSources()
        sources.hrv = "oura"
        row.recordSources(sources)
        #expect(row.hrvSource == "oura")
        #expect(row.sleepSource == "apple/a")
        #expect(row.recentHRV.isEmpty)
    }
}
