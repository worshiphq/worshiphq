import { privateScope } from "@/lib/private-churches";

/** What the totals on this admin's screens cover, said wherever a total leaves a church out. Null for everyone else. */
export const listedHere = () => (privateScope() ? "churches listed here" : null);

export function ListedNote({ children }: { children?: React.ReactNode }) {
  return privateScope() ? <p className="mb-3 text-xs text-slate-400">{children ?? "Totals: churches listed here"}</p> : null;
}
