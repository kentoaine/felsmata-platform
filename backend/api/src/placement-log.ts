type PlacementFailure = "placement_record_failed" | "placement_missed_update_failed";

export function logPlacementFailure(event: PlacementFailure): void {
  console.warn(event);
}
