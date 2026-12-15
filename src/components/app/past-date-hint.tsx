import Link from "@/components/ui/app-link";
import { isPastDate } from "@/lib/past-records/shared";

/** Under a date box: an old date there still changes today's account balance, so point to Past records. */
export function PastDateHint({ date }: { date: string }) {
  if (!isPastDate(date, new Date().toISOString().slice(0, 10), 31)) return null;
  return (
    <p className="mt-1.5 text-xs text-ink-muted">
      Saving here adds this to today&rsquo;s account balance. For old money already banked or spent, use <Link href="/app/past-records" className="font-medium text-primary underline">Past records</Link> instead.
    </p>
  );
}

/** A quiet line at the end of the Giving, Expenses and Money out pages. */
export function PastRecordsLink({ what }: { what: "giving" | "spending" }) {
  return (
    <p className="mt-5 text-sm text-ink-muted">
      Have older {what} in a book or Excel sheet? <Link href="/app/past-records" className="font-medium text-primary underline">Enter it in Past records</Link>. Nobody is texted and your balances stay right.
    </p>
  );
}
