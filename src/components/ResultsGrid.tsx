"use client";

import React from "react";
import type { ResultsGridViewProps } from "@/components/results-grid/ResultsGridView";
import { ResultsGridView } from "@/components/results-grid/ResultsGridView";
import { resolveSqlGrammar } from "@/lib/sql/grammar";

export type { CellChange } from "@/components/results-grid/ResultsGridView";

type ResultsGridProps = Omit<ResultsGridViewProps, "resultGrammar">;

/**
 * The published results grid: the grid's body (`ResultsGridView` in src/components/results-grid/) rendered with the
 * compatibility grammar. The body is the view the VS Code Results webview renders from data, so that bundle reads no
 * engine catalog.
 */
export function ResultsGrid(props: ResultsGridProps): React.JSX.Element {
  return <ResultsGridView {...props} resultGrammar={resolveSqlGrammar()} />;
}
