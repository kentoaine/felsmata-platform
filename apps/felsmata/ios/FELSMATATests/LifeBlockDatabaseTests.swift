import Foundation
import GRDB
import Testing
@testable import FELSMATA

struct LifeBlockDatabaseTests {
    private let weekly = LifeBlock.Schedule.weekly(weekdays: [2, 4], startMinute: 1350, endMinute: 90)
    private let once = LifeBlock.Schedule.once(start: Date(timeIntervalSince1970: 1800), end: Date(timeIntervalSince1970: 3600))

    @Test func kindsHaveIndependentTaskAndCallDefaults() {
        for kind in LifeBlock.Kind.allCases {
            let block = LifeBlock(kind: kind, schedule: weekly)
            #expect(block.blocksTasks == (kind != .coreTime))
            #expect(block.blocksCalls)
        }
        let coreTime = LifeBlock(kind: .coreTime, blocksTasks: true, blocksCalls: false, schedule: weekly)
        #expect(!coreTime.blocksTasks && coreTime.blocksCalls)
        let tasksOnly = LifeBlock(kind: .experiment, blocksTasks: true, blocksCalls: false, schedule: weekly)
        #expect(tasksOnly.blocksTasks && !tasksOnly.blocksCalls)
    }

    @Test func lifeBlocksRoundTripEditAndDelete() throws {
        let database = try LocalDatabase(path: nil)
        let block = LifeBlock(kind: .coreTime, name: "午前の予定", schedule: weekly)
        let other = LifeBlock(kind: .leisure, schedule: once)
        try database.save(block)
        try database.save(other)
        #expect(try database.lifeBlocks() == [block, other])

        let updated = LifeBlock(id: block.id, kind: .experiment, name: "午後の予定",
                                blocksTasks: true, blocksCalls: false, schedule: once)
        try database.save(updated)
        #expect(try database.lifeBlocks() == [updated, other])
        try database.removeLifeBlock(id: block.id)
        #expect(try database.lifeBlocks() == [other])
    }

    @Test func legacyCoreTimeFlagsStayOutOfPlanEventsAndNormalizeOnSave() throws {
        let database = try LocalDatabase(path: nil)
        try database.save(LifeBlock(kind: .coreTime, schedule: once))
        try database.queue.write { db in
            try db.execute(sql: "UPDATE lifeSpan SET blocksTasks = 1, blocksCalls = 0")
        }

        let loaded = try #require(try database.lifeBlocks().first)
        #expect(!loaded.blocksTasks && loaded.blocksCalls)
        let plan = LifeBlockSchedule.plan(calendarEvents: [], blocks: [loaded], now: Date(timeIntervalSince1970: 0))
        #expect(plan.events.isEmpty)

        try database.save(loaded)
        let flagsNormalized = try database.queue.read { db in
            try Bool.fetchOne(db, sql: "SELECT blocksTasks = 0 AND blocksCalls = 1 FROM lifeSpan")
        }
        #expect(flagsNormalized == true)
    }

    @Test func mealAndPrepValuesCanBeReplacedAndCleared() throws {
        let database = try LocalDatabase(path: nil)
        #expect(try database.lifeRoutine() == LifeRoutine())
        let routine = LifeRoutine(breakfast: 0, dinner: 1439, prepMinutes: 180)
        try database.save(routine)
        #expect(try database.lifeRoutine() == routine)
        let updated = LifeRoutine(lunch: 720, prepMinutes: 0)
        try database.save(updated)
        #expect(try database.lifeRoutine() == updated)
        try database.save(LifeRoutine())
        #expect(try database.lifeRoutine() == LifeRoutine())
    }

    @Test func invalidSchedulesAndMinutesDoNotReplaceSavedValues() throws {
        let database = try LocalDatabase(path: nil)
        let saved = LifeBlock(kind: .experiment, schedule: weekly)
        try database.save(saved)
        let invalidSchedules: [LifeBlock.Schedule] = [
            .weekly(weekdays: [], startMinute: 0, endMinute: 60),
            .weekly(weekdays: [8], startMinute: 0, endMinute: 60),
            .weekly(weekdays: [1], startMinute: -1, endMinute: 60),
            .weekly(weekdays: [1], startMinute: 0, endMinute: 1440),
            .weekly(weekdays: [1], startMinute: 60, endMinute: 60),
            .once(start: .distantFuture, end: .distantPast),
        ]
        for schedule in invalidSchedules {
            var block = saved
            block.schedule = schedule
            #expect(throws: LifeSettingsError.self) { try database.save(block) }
        }
        #expect(try database.lifeBlocks() == [saved])

        let savedRoutine = LifeRoutine(lunch: 720)
        try database.save(savedRoutine)
        for routine in [LifeRoutine(breakfast: -1), LifeRoutine(dinner: 1440),
                        LifeRoutine(prepMinutes: -1), LifeRoutine(prepMinutes: 181)] {
            #expect(throws: LifeSettingsError.self) { try database.save(routine) }
        }
        #expect(try database.lifeRoutine() == savedRoutine)
    }

    @Test func eraseAllClearsLifeBlockAndRoutineTables() throws {
        let database = try LocalDatabase(path: nil)
        try database.save(LifeBlock(kind: .other, schedule: weekly))
        try database.save(LifeRoutine(breakfast: 420, prepMinutes: 30))
        try database.eraseAll()
        #expect(try database.lifeBlocks().isEmpty)
        let routineRows = try database.queue.read { db in try LifeRoutine.fetchCount(db) }
        #expect(routineRows == 0)
    }
}
