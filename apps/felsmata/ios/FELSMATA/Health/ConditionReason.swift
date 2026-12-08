enum ConditionReason {
    static func message(for key: String?) -> String? {
        switch key {
        case "low_heavy_later": "余裕の目安が低めなので、重い作業は後半に"
        case "good_heavy_morning": "余裕の目安が高めなので、重い作業は前半に"
        default: nil
        }
    }
}
