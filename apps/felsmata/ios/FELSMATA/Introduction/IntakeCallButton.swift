import SwiftUI

/// 「通話で確かめる」。どの入口から押しても、対話で見送っていない残りの答えを反映してから通話に進む。
struct IntakeCallButton: View {
    @State private var pressed = false
    let talk: IntroductionTalk
    let count: Int
    /// 残りを反映できたら真。できなければ理由を `talk.trouble` に残し、押し直せる。
    let finish: (_ ready: Bool) -> Void

    var body: some View {
        PrimaryButton((talk.unanswered > 0 ? "反映して、" : "") + "通話で確かめる　\(count)", symbol: "phone.fill") { pressed = true }
            .dimmedWhenDisabled(!talk.choices.isEmpty || pressed)
            .task(id: pressed) {
                guard pressed else { return }
                let ready = await talk.acceptRest()
                guard !Task.isCancelled else { return }
                pressed = false
                finish(ready)
            }
    }
}
