import { createContext, type ReactNode } from "react";

/**
 * Where the detail is shown — the side panel, the large overlay or the work item's own page — and the host's own
 * buttons (open in a page, expand or shrink, close), which sit at the end of the detail's top row.
 */
export type DetailHost = { kind: "panel" | "wide" | "page"; controls?: ReactNode };
export const DetailHostContext = createContext<DetailHost>({ kind: "page" });
