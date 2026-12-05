export type DeskModalKind =
  | null
  | "submit"
  | "accept"
  | "changes"
  | "release"
  | "decline"
  | "cancel";

export type RunDeskAction = (fn: () => Promise<void>, successMsg: string) => Promise<void>;
