import XCTest

final class NavigationTests: XCTestCase {
    @MainActor
    func testTaskDraftAndSettings() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-sampleData", "-AppleLanguages", "(ja)", "-AppleLocale", "ja_JP"]
        app.launch()

        func capture(_ name: String) {
            let image = XCTAttachment(screenshot: app.screenshot())
            image.name = name
            image.lifetime = .keepAlways
            add(image)
        }

        let home = app.tabBars.buttons["ホーム"]
        XCTAssertTrue(home.waitForExistence(timeout: 20))
        XCTAssertTrue(home.isSelected)
        capture("home")

        app.tabBars.buttons["タスク"].tap()
        let details = app.buttons["詳しく追加"]
        XCTAssertTrue(details.waitForExistence(timeout: 5))
        details.tap()
        let sheet = app.navigationBars["タスクを追加"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        let save = sheet.buttons["追加"]
        XCTAssertFalse(save.isEnabled)
        let title = app.textFields["タスクの名前"]
        title.tap()
        title.typeText("QA")
        XCTAssertTrue(save.wait(for: \.isEnabled, toEqual: true, timeout: 5))
        capture("draft")
        sheet.buttons["閉じる"].tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))
        details.tap()
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        XCTAssertFalse(save.isEnabled)
        sheet.buttons["閉じる"].tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

        home.tap()
        app.buttons["設定"].tap()
        let close = app.buttons["settings-close"]
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        capture("settings")
        close.tap()
        XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        XCTAssertTrue(home.isSelected)
    }
}
