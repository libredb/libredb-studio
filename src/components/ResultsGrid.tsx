"use client";

import React from "react";
import type { ResultsGridViewProps } from "@/components/results-grid/ResultsGridView";
import { ResultsGridView } from "@/components/results-grid/ResultsGridView";
import { UnknownProviderError } from "@/lib/db/errors";
import { typeIdRefusal } from "@/lib/db/type-id";
import { resolveSqlGrammar } from "@/lib/sql/grammar";
import type { DatabaseType } from "@/lib/types";

export type { CellChange } from "@/components/results-grid/ResultsGridView";

interface ResultsGridProps extends Omit<ResultsGridViewProps, "resultGrammar"> {
  /**
   * The dialect `resultQuery` is read under; `#` and `[…]` mean different things (#292).
   * Studio holds no grammar by type id, so a defined value is refused by name as the grid renders: it throws
   * `UnknownProviderError` before any hook or reader runs with it, so the host's error boundary receives it. The prop
   * keeps its published `DatabaseType` type until the pull request that retypes `DatabaseType` decides its future.
   */
  databaseType?: DatabaseType;
}

/**
 * The published results grid: it refuses a defined `databaseType` by name, then renders the grid's body
 * (`ResultsGridView` in src/components/results-grid/) with the compatibility grammar. The body is the view the VS Code Results webview renders
 * from data, so that bundle reads no engine catalog.
 */
export function ResultsGrid({ databaseType, ...props }: ResultsGridProps): React.JSX.Element {
  // Before the body renders, so a refused value never reaches the grammar lookup or the result-order reader (FND-1).
  // The throw is the same on every render that has the value.
  if (databaseType !== undefined) throw new UnknownProviderError(typeIdRefusal(databaseType));
  return <ResultsGridView {...props} resultGrammar={resolveSqlGrammar()} />;
}
