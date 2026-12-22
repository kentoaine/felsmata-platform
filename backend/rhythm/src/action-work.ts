export type Demand = 1 | 2 | 3;
export type EstimateSource = "stated" | "observed" | "table" | "llm" | "default";

export interface ActionWork {
  id: string;
  taskId: string;
  title: string;
  order: number;
  minutes: number;
  minutesSource: EstimateSource;
  demand: { cognitive: Demand; physical: Demand; emotional: Demand };
  splittable: boolean;
  aiAssist: "none" | "prep";
}
