import Foundation
import Testing
@testable import FELSMATA

struct TaskSwipeTests {
    private let id = UUID()

    @Test func onlyHorizontalMovementBeginsASwipe() {
        #expect(TaskSwipe.isHorizontal(CGPoint(x: 20, y: -19)))
        #expect(TaskSwipe.isHorizontal(CGPoint(x: -20, y: 19)))
        #expect(!TaskSwipe.isHorizontal(CGPoint(x: -20, y: -20)))
        #expect(!TaskSwipe.isHorizontal(CGPoint(x: 20, y: -21)))
        #expect(!TaskSwipe.isHorizontal(.zero))
    }

    @Test(arguments: [CGFloat(-1), 1])
    func releaseDistancesAndDirection(sign: CGFloat) {
        let action: TaskSwipe.Action = sign > 0 ? .completion : .confirmDeletion
        var swipe = TaskSwipe.closed
        func release(_ distance: CGFloat) -> TaskSwipe.Action? {
            swipe = .closed
            return swipe.finish(on: id, translation: CGPoint(x: distance * sign, y: 0), cancelled: false)
        }

        #expect(release(TaskSwipe.revealDistance - 1) == nil)
        #expect(swipe == .closed)
        #expect(release(TaskSwipe.revealDistance) == nil)
        #expect(swipe == .revealed(id, action))
        #expect(swipe.offset(for: id, translation: 0) == sign * TaskSwipe.buttonWidth)
        #expect(TaskSwipe.buttonWidth >= 44)
        #expect(release(TaskSwipe.fullDistance - 1) == nil)
        #expect(swipe == .revealed(id, action))
        #expect(release(TaskSwipe.fullDistance) == action)
        #expect(swipe == .closed)
        #expect(release(400) == action)
        #expect(swipe == .closed)
    }

    @Test func cancelledAndVerticalDragsNeverPerformAnAction() {
        var swipe = TaskSwipe.revealed(id, .completion)
        #expect(swipe.finish(on: id, translation: CGPoint(x: 180, y: 0), cancelled: true) == nil)
        #expect(swipe == .closed)
        #expect(swipe.finish(on: id, translation: CGPoint(x: -160, y: 170), cancelled: false) == nil)
        #expect(swipe == .closed)
    }

    @Test func anotherRowOrScrollingClosesTheRevealedButton() {
        var swipe = TaskSwipe.revealed(id, .confirmDeletion)
        let other = UUID()
        #expect(swipe.offset(for: other, translation: 0) == 0)
        swipe.close(except: id)
        #expect(swipe == .revealed(id, .confirmDeletion))
        swipe.close(except: other)
        #expect(swipe == .closed)
        swipe = .revealed(id, .completion)
        swipe.close()
        #expect(swipe == .closed)
    }

    @Test func closingCannotTriggerTheOppositeAction() {
        var swipe = TaskSwipe.revealed(id, .confirmDeletion)
        #expect(swipe.finish(on: id, translation: CGPoint(x: 300, y: 0), cancelled: false) == nil)
        #expect(swipe == .closed)
        swipe = .revealed(id, .completion)
        #expect(swipe.finish(on: id, translation: CGPoint(x: -300, y: 0), cancelled: false) == nil)
        #expect(swipe == .closed)
    }
}
