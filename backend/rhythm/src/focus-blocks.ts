export interface FreeWindow {
  start: number;
  end: number;
}

export interface Block {
  kind: "focus" | "break";
  start: number;
  end: number;
  taskId?: string;
  stepId?: string;
  title: string;
}
