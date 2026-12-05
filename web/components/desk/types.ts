export type DeskModalKind =
  | null
  | "return"
  | "submit"
  | "accept"
  | "changes"
  | "release"
  | "derive"
  | "decline"
  | "cancel";

export type RunDeskAction = (fn: () => Promise<void>, successMsg: string) => Promise<void>;
