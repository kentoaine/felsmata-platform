enum ConditionReason {
    static func message(for key: String?) -> String? {
        switch key {
        case "low_heavy_later": "重い作業は後半に"
        case "good_heavy_morning": "重い作業は前半に"
        case "sleep_heavy_later": "重い作業は後半に"
        default: nil
        }
    }
}
