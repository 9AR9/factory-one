import Link from "next/link";
import {
  ChevronFirst,
  ChevronLast,
  ChevronLeft,
  ChevronRight,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Pagination } from "@/lib/dashboard/pagination";

/** First / previous / next / last links; `hrefForPage` builds each target so it can carry along a search or sort. */
function PaginationNav({
  hrefForPage,
  pagination,
  total,
  noun,
  label = "Pagination",
}: {
  hrefForPage: (page: number) => string;
  pagination: Pagination;
  total: number;
  noun: string;
  /** The landmark's name -- give each pager on a page its own so they can be told apart. */
  label?: string;
}) {
  const { page, pageCount, from, to, hasPrevious, hasNext } = pagination;

  return (
    <nav
      aria-label={label}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-sm"
    >
      <p className="text-muted-foreground">
        {total === 0
          ? `No ${noun}`
          : `${from.toLocaleString("en-US")}–${to.toLocaleString("en-US")} of ${total.toLocaleString("en-US")} ${noun}`}
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          variant="outline"
          size="sm"
          disabled={!hasPrevious}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          nativeButton={false}
          render={hasPrevious ? <Link href={hrefForPage(1)} /> : <span />}
        >
          <ChevronFirst />
          First
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!hasPrevious}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          nativeButton={false}
          render={
            hasPrevious ? <Link href={hrefForPage(page - 1)} /> : <span />
          }
        >
          <ChevronLeft />
          Previous
        </Button>
        <span className="text-muted-foreground">
          Page {page} of {pageCount}
        </span>
        <Button
          variant="outline"
          size="sm"
          disabled={!hasNext}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          nativeButton={false}
          render={hasNext ? <Link href={hrefForPage(page + 1)} /> : <span />}
        >
          Next
          <ChevronRight />
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!hasNext}
          className="aria-disabled:pointer-events-none aria-disabled:opacity-50"
          nativeButton={false}
          render={
            hasNext ? <Link href={hrefForPage(pageCount - 1)} /> : <span />
          }
        >
          Last
          <ChevronLast />
        </Button>
      </div>
    </nav>
  );
}

export { PaginationNav };
