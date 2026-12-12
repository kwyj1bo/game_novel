import { ApiClient } from "./api";

export interface Screen {
  main: HTMLElement;
  api: ApiClient;
  signal: AbortSignal;
  go(path: string): void;
}
