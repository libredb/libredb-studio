"use client";

import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import {
  Background,
  Controls,
  MiniMap,
  Panel,
  ReactFlow,
  ReactFlowProvider,
  getNodesBounds,
  useReactFlow,
  type EdgeTypes,
  type Node,
  type NodeChangeset,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { relationCountLabel, relationObjects, type DetailedObject } from "@/lib/db/detailed-object";
import { objectPathLabel } from "@/lib/db/object-path";
import type { ProviderCapabilities } from "@/lib/db/types";
import { CircleAlert, Download, Info, LoaderCircle, Search, X } from "lucide-react";
import { BoundedMessage } from "@/components/BoundedMessage";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import { useToast } from "@/hooks/use-toast";
import { logger } from "@/lib/logger";
import { DiagramActionsContext, type DiagramActions } from "./schema-diagram/diagram-context";
import { FkEdge } from "./schema-diagram/FkEdge";
import { TableNode } from "./schema-diagram/TableNode";
import { EXPORT_BACKGROUND, exportViewportImage } from "./schema-diagram/export";
import { buildGraph, graphSignature, type FkFlowEdge, type TableFlowNode } from "./schema-diagram/graph";
import { createHighlightStore, HighlightStoreProvider } from "./schema-diagram/highlight-store";
import { buildElkGraph, applyLayout } from "./schema-diagram/layout";
import { createLayoutEngine, type LayoutEngine } from "./schema-diagram/layout-engine";
import { useEffectiveTheme } from "@/hooks/use-effective-theme";

// Module-scope identity: a fresh nodeTypes/edgeTypes object per render would
// remount every node (React Flow warns about exactly this).
const nodeTypes: NodeTypes = { table: TableNode };
const edgeTypes: EdgeTypes = { fk: FkEdge };

// Viewport culling pays off on large graphs but adds overhead on small ones;
// the minimap becomes noise (and rendering cost) past a few hundred tables.
const CULLING_THRESHOLD = 100;
const MINIMAP_THRESHOLD = 300;

/** Lets the exporting/layouting spinner paint before heavy synchronous work. */
function yieldToPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => setTimeout(resolve, 0));
    } else {
      setTimeout(resolve, 0);
    }
  });
}

interface SchemaDiagramProps {
  schema: readonly DetailedObject[];
  onClose: () => void;
  /**
   * The provider's own declaration. WHICH kinds this diagram draws is a filter over the
   * kinds the engine declared with `role: "relation"`, not a constant in this file: a
   * diagram is columns and foreign keys, which is what a relation has and a routine, a
   * trigger and a dictionary do not. A new engine's relation kind is therefore
   * drawn with no change here (#789).
   *
   * Optional because the metadata read is asynchronous, and an empty canvas while it is in
   * flight would read as a database with no tables.
   */
  capabilities?: ProviderCapabilities;
  /**
   * Why the catalog read behind `schema` failed, or null when it did not. A failed read empties
   * `schema`, so without it this canvas drew its spinner over a read that had already ended and
   * never resolved. The read's own words are drawn.
   */
  schemaError?: string | null;
  /**
   * Whether the catalog is being read now: the spinner, not a previous read's failure. False says
   * the read has ended, so an empty schema has nothing to draw; left out, an empty schema keeps the
   * spinner, because nothing then says whether a read is still on its way.
   */
  isLoadingSchema?: boolean;
  /** Asks for the catalog read again; the failure draws Try again only when one is handed in. */
  onRetrySchema?: () => void;
}

/**
 * @xyflow paints its own canvas and reads none of the CSS tokens, so the diagram
 * chrome is the second surface — after the charts — that has to be handed a
 * palette. Each mode is picked for its own ground: the minimap swatch in
 * particular cannot simply be flipped, since the dark blue that reads on a light
 * minimap disappears against the dark one.
 */
const DIAGRAM_THEME = {
  dark: {
    /** Dot grid. Recessive: it gives the eye a scale, it is not a feature. */
    background: "#1a1a1a",
    minimapNode: "#3987e5",
    minimapMask: "rgba(0,0,0,0.7)",
    minimapSurface: "#0d0d0d",
    minimapBorder: "rgba(255,255,255,0.1)",
  },
  light: {
    background: "#d4d4d8",
    minimapNode: "#2a78d6",
    minimapMask: "rgba(255,255,255,0.7)",
    minimapSurface: "#ffffff",
    minimapBorder: "rgba(9,9,11,0.14)",
  },
} as const;

function SchemaDiagramInner({
  schema,
  onClose,
  capabilities,
  schemaError = null,
  isLoadingSchema,
  onRetrySchema,
}: SchemaDiagramProps) {
  const mode = useEffectiveTheme();
  const diagram = DIAGRAM_THEME[mode];
  const [selectedNode, setSelectedNode] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const deferredQuery = useDeferredValue(searchQuery);
  const [compactMode, setCompactMode] = useState(false);
  const [expandedTables, setExpandedTables] = useState<ReadonlySet<string>>(new Set());
  const [exporting, setExporting] = useState<"png" | "svg" | null>(null);
  // The signature of the last layout that COMPLETED. The spinner is derived
  // from it rather than held as its own boolean, so it can never disagree
  // with what the layout effect actually did.
  const [layoutedSignature, setLayoutedSignature] = useState<string | null>(null);
  const reactFlowInstance = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);
  const layoutEngineRef = useRef<LayoutEngine | null>(null);
  // State, not a ref: render hands the store to the provider, and refs must
  // not be read during render. The lazy initializer keeps it to one store per
  // component instance (useRef would rebuild and discard one every render).
  const [highlightStore] = useState(createHighlightStore);
  const { toast } = useToast();

  // What this canvas may draw at all: the engine's declared relation kinds.
  const relations = useMemo(() => relationObjects(schema, capabilities), [schema, capabilities]);

  // Filter tables by search (deferred so typing stays responsive on large schemas)
  const filteredSchema = useMemo(() => {
    if (!deferredQuery.trim()) return relations;
    const q = deferredQuery.toLowerCase();
    return relations.filter((t) => t.name.toLowerCase().includes(q));
  }, [relations, deferredQuery]);

  const graph = useMemo(
    () => buildGraph(filteredSchema, { compact: compactMode, expandedTables: new Set(expandedTables), capabilities }),
    [filteredSchema, compactMode, expandedTables, capabilities],
  );

  // The STRUCTURE of the graph (tables, relationships, compact mode). Both the
  // layout effect and the spinner read it, so it is computed once.
  const signature = useMemo(() => graphSignature(graph, compactMode), [graph, compactMode]);

  // FK neighbors per table, for selection highlighting.
  const adjacency = useMemo(() => {
    const map = new Map<string, Set<string>>();
    for (const edge of graph.edges) {
      if (!map.has(edge.source)) map.set(edge.source, new Set());
      if (!map.has(edge.target)) map.set(edge.target, new Set());
      map.get(edge.source)?.add(edge.target);
      map.get(edge.target)?.add(edge.source);
    }
    return map;
  }, [graph.edges]);

  const [nodes, setNodes] = useState<TableFlowNode[]>(graph.nodes);
  const [edges, setEdges] = useState<FkFlowEdge[]>(graph.edges);
  const nodesRef = useRef(nodes);
  // Latest-value mirror for the async exporter, updated at commit time: a
  // render React throws away must not be able to poison it.
  useEffect(() => {
    nodesRef.current = nodes;
  });
  // Last known position per table: survives graph rebuilds so user drags and
  // ELK results are not thrown away by cosmetic changes (expand, re-renders).
  const positionsRef = useRef(new Map<string, { x: number; y: number }>());
  const lastLayoutSigRef = useRef<string | null>(null);

  const restorePositions = useCallback((graphNodes: TableFlowNode[]) => {
    return graphNodes.map((node) => {
      const position = positionsRef.current.get(node.id);
      return position ? { ...node, position } : node;
    });
  }, []);

  // The nodes/edges arrays are state rather than derived values because React
  // Flow writes back into them (drag positions, selection, measured flags), so
  // a rebuilt graph is copied in during render - React's "adjust state when a
  // prop changes" - instead of one commit later in an effect, which would hand
  // <ReactFlow> a frame of nodes belonging to the previous graph.
  const [prevGraph, setPrevGraph] = useState(graph);
  if (graph !== prevGraph) {
    setPrevGraph(graph);
    // Updater form on purpose: restorePositions reads a ref, which is only
    // legal once React is processing the update rather than during render.
    setNodes(() => restorePositions(graph.nodes));
    setEdges(graph.edges);
  }

  // A selection whose table left the graph (filtered out, or dropped by the
  // async second-phase schema) is invalid the moment the graph rebuilds. The
  // memo matters: onNodesChange re-renders on every drag frame, and this scan
  // is O(nodes).
  const selectedTable = useMemo(
    () => graph.nodes.find((n) => n.id === selectedNode)?.data.table ?? null,
    [graph, selectedNode],
  );
  const selectionInGraph = selectedNode === null || selectedTable !== null;
  if (!selectionInGraph) {
    setSelectedNode(null);
  }

  // No boolean of its own: the spinner is on exactly while the current
  // structure has no completed layout behind it.
  const isLayouting = graph.nodes.length > 0 && signature !== layoutedSignature;

  // The sync above has already put the nodes on screen at their grid or
  // remembered positions; this moves them to their ELK positions once the
  // (worker-backed) layout resolves. ELK re-runs only when the graph
  // STRUCTURE changes (tables, relationships, compact mode) - including when
  // FK relations arrive from the async second-phase schema fetch. Cosmetic
  // rebuilds (expanding a table's columns) keep positions and viewport.
  useEffect(() => {
    if (graph.nodes.length === 0) return;

    // The signature is recorded only AFTER a layout completes - an effect
    // re-run that cancels an in-flight layout (e.g. useReactFlow identity
    // settling on mount) must run ELK again, not skip it. It stays a REF, and
    // layoutedSignature stays out of this dep array: a bookkeeping write that
    // re-ran the effect would fire its cleanup and cancel the pending fitView.
    if (signature === lastLayoutSigRef.current) return;

    let cancelled = false;
    if (!layoutEngineRef.current) {
      layoutEngineRef.current = createLayoutEngine();
    }
    const elkGraph = buildElkGraph(graph.nodes, graph.edges);
    layoutEngineRef.current
      .layout(elkGraph)
      .then((result) => {
        if (cancelled) return;
        // Recorded for null results too: a known-failed layout must not be
        // retried on every cosmetic rebuild (only cancelled runs may retry).
        lastLayoutSigRef.current = signature;
        setLayoutedSignature(signature);
        if (!result) return; // keep the grid fallback
        const layouted = applyLayout(graph.nodes, result);
        for (const node of layouted) {
          positionsRef.current.set(node.id, node.position);
        }
        setNodes(layouted);
        void yieldToPaint().then(() => {
          // React Flow 13 reads a bare number as pixels; 6.5% is what v12's legacy 0.15 meant.
          if (!cancelled) reactFlowInstance.fitView({ padding: "6.5%" });
        });
      })
      .catch(() => {
        if (cancelled) return;
        lastLayoutSigRef.current = signature;
        setLayoutedSignature(signature);
      });

    return () => {
      cancelled = true;
    };
  }, [graph, signature, reactFlowInstance]);

  // Tear down the layout worker with the component. The ref is nulled so a
  // StrictMode remount creates a fresh engine instead of reusing a disposed
  // worker.
  useEffect(() => {
    return () => {
      void layoutEngineRef.current?.dispose();
      layoutEngineRef.current = null;
    };
  }, []);

  // Push the selection into the external store the memoized nodes and edges
  // subscribe to. This also refreshes the neighbor set when relationships
  // change under an active selection (FK data arrives asynchronously). The
  // store's own equality check swallows the duplicate of what selectTable
  // already pushed synchronously from the click.
  useEffect(() => {
    highlightStore.select(selectedNode, selectedNode ? (adjacency.get(selectedNode) ?? new Set()) : undefined);
  }, [highlightStore, adjacency, selectedNode]);

  const onNodesChange = useCallback((changes: NodeChangeset<TableFlowNode>) => {
    for (const change of changes) {
      if (change.type === "position" && change.position) {
        positionsRef.current.set(change.id, change.position);
      }
    }
    setNodes((current) => changes.applyTo(current));
  }, []);

  const selectTable = useCallback(
    (table: string | null) => {
      setSelectedNode(table);
      // Pushed here as well as from the effect so the panel and the node
      // borders update in ONE commit on the click path.
      highlightStore.select(table, table ? (adjacency.get(table) ?? new Set()) : undefined);
    },
    [adjacency, highlightStore],
  );

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      selectTable(selectedNode === node.id ? null : node.id);
    },
    [selectTable, selectedNode],
  );

  const onPaneClick = useCallback(() => {
    selectTable(null);
  }, [selectTable]);

  const diagramActions = useMemo<DiagramActions>(
    () => ({
      // The NODE ID, which `buildGraph` writes as the object's `diagramNodeId`: a label is shared
      // by two objects in two containers and expanded whichever the set answered for (#789).
      toggleExpand: (nodeId: string) => {
        setExpandedTables((current) => {
          const next = new Set(current);
          if (next.has(nodeId)) {
            next.delete(nodeId);
          } else {
            next.add(nodeId);
          }
          return next;
        });
      },
    }),
    [],
  );

  const exportDiagram = useCallback(
    async (format: "png" | "svg") => {
      if (exporting) return;
      const viewport = containerRef.current?.querySelector<HTMLElement>(".react-flow__viewport");
      if (!viewport || nodesRef.current.length === 0) {
        toast({ title: "Export failed", description: "There is no diagram to export.", variant: "destructive" });
        return;
      }

      setExporting(format);
      try {
        // Two paint yields: the first lets React commit the exporting state
        // (which also disables viewport culling so every node is in the DOM),
        // the second lets the newly mounted nodes paint before the snapshot.
        await yieldToPaint();
        await yieldToPaint();
        // Read nodes AFTER the yields: newly mounted (previously culled)
        // nodes report their measured dimensions during that window, and
        // bounds must include them.
        const bounds = getNodesBounds(nodesRef.current);
        // The file carries no page behind it, so it takes the ground of the
        // theme the diagram is being read in.
        await exportViewportImage(format, { viewport, bounds, background: EXPORT_BACKGROUND[mode] });
      } catch (error) {
        logger.warn("Diagram export failed", {
          route: "SchemaDiagram",
          format,
          error: error instanceof Error ? error.message : String(error),
        });
        toast({
          title: `${format.toUpperCase()} export failed`,
          description: error instanceof Error ? error.message : String(error),
          variant: "destructive",
        });
      } finally {
        setExporting(null);
      }
    },
    [exporting, mode, toast],
  );

  // Warn when the DISPLAYED graph runs on guesses: either the schema carries
  // no FK data at all, or the current (possibly filtered) view fell back to
  // dashed heuristic edges because no FK is usable within it.
  const schemaHasFkData = relations.some((t) => (t.foreignKeys || []).length > 0);
  const showHeuristicWarning = graph.usedHeuristic || !schemaHasFkData;
  const heuristicWarningText = graph.usedHeuristic
    ? `${schemaHasFkData ? "No usable FK relationships in this view." : "No FK data available."} Showing heuristic relationships (dashed).`
    : "No FK data available.";

  // These three states cover the editor with no diagram on them, so each draws the diagram's own
  // Close: a read that keeps failing, or one still running, must not leave the editor out of reach.
  const overlayClose = (
    <Button
      variant="outline"
      size="icon"
      className="absolute top-4 right-4 rounded-full bg-raised dark:bg-raised border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill"
      onClick={onClose}
      aria-label="Close schema diagram"
    >
      <X strokeWidth={1.5} className="w-3.5 h-3.5" />
    </Button>
  );

  // Drawn as the sidebar's object tree draws a failed read: the read's own message and Try again.
  if (relations.length === 0 && schemaError !== null && isLoadingSchema !== true) {
    return (
      <div
        data-testid="diagram-read-failed"
        className="absolute inset-0 z-50 bg-canvas flex flex-col items-center justify-center px-6 text-center"
      >
        {overlayClose}
        <CircleAlert strokeWidth={1.5} className="w-8 h-8 text-warning mb-4" />
        <h3 className="text-foreground text-xs font-medium mb-1">The objects could not be read</h3>
        <p className="w-full max-w-md text-xs text-muted-foreground leading-relaxed">
          <BoundedMessage message={schemaError} />
        </p>
        {onRetrySchema !== undefined && (
          <button
            type="button"
            onClick={onRetrySchema}
            className="mt-3 rounded-md bg-brand-solid hover:bg-brand-solid-hover text-white px-3 py-1.5 text-xs font-medium transition-colors"
          >
            Try again
          </button>
        )}
      </div>
    );
  }

  // A read that ended with no relation in it: an empty database, or a connection whose objects are
  // not read until it is used. SchemaExplorer says the same for the same state.
  if (relations.length === 0 && schemaError === null && isLoadingSchema === false) {
    return (
      <div
        data-testid="diagram-empty"
        className="absolute inset-0 z-50 bg-canvas flex flex-col items-center justify-center px-6 text-center"
      >
        {overlayClose}
        <Info strokeWidth={1.5} className="w-8 h-8 text-fg-muted mb-4" />
        <h3 className="text-foreground text-xs font-medium mb-1">No objects to draw</h3>
        <p className="max-w-md text-xs text-muted-foreground leading-relaxed">
          No table, view or other object with columns has been read for this connection.
        </p>
      </div>
    );
  }

  if (relations.length === 0) {
    return (
      <div className="absolute inset-0 z-50 bg-canvas flex flex-col items-center justify-center">
        {overlayClose}
        <LoaderCircle strokeWidth={1.5} className="w-8 h-8 text-brand animate-spin mb-4" />
        <p className="text-fg-muted text-xs">Generating ERD Diagram...</p>
      </div>
    );
  }

  return (
    <motion.div
      initial={{ opacity: 0, scale: 0.95 }}
      animate={{ opacity: 1, scale: 1 }}
      className="absolute inset-0 z-40 bg-canvas"
      ref={containerRef}
    >
      <HighlightStoreProvider value={highlightStore}>
        <DiagramActionsContext.Provider value={diagramActions}>
          <ReactFlow
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeClick={onNodeClick}
            onPaneClick={onPaneClick}
            fitView
            minZoom={0.05}
            maxZoom={2.5}
            onlyRenderVisibleElements={nodes.length > CULLING_THRESHOLD && exporting === null}
            nodesConnectable={false}
            // React Flow 13 defaults this to true, which paints a selected table's edges over their
            // cardinality badges; the highlight store already marks those edges.
            elevateEdgesOnSelect={false}
            // Drives @xyflow's OWN chrome (handles, attribution, control glyphs).
            forceColorMode={mode}
          >
            <Background color={diagram.background} gap={20} />
            {/* `fill-fg` rather than `fill-white`: the control glyphs are ink. */}
            <Controls showInteractive={false} className="bg-raised border-hairline-strong fill-fg" />
            {nodes.length <= MINIMAP_THRESHOLD && (
              <MiniMap
                pannable
                zoomable
                nodeColor={diagram.minimapNode}
                maskColor={diagram.minimapMask}
                style={{
                  backgroundColor: diagram.minimapSurface,
                  border: `1px solid ${diagram.minimapBorder}`,
                }}
              />
            )}

            {/* Close button */}
            <Panel position="top-right" className="p-4">
              <div className="flex items-center gap-2">
                {/* Export buttons */}
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-raised dark:bg-raised border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill text-xs gap-1"
                  disabled={exporting !== null}
                  onClick={() => exportDiagram("png")}
                >
                  {exporting === "png" ? (
                    <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download strokeWidth={1.5} className="w-3 h-3" />
                  )}{" "}
                  PNG
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className="bg-raised dark:bg-raised border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill text-xs gap-1"
                  disabled={exporting !== null}
                  onClick={() => exportDiagram("svg")}
                >
                  {exporting === "svg" ? (
                    <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin" />
                  ) : (
                    <Download strokeWidth={1.5} className="w-3 h-3" />
                  )}{" "}
                  SVG
                </Button>
                <Button
                  variant="outline"
                  size="sm"
                  className={`bg-raised dark:bg-raised border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill text-xs ${compactMode ? "text-brand" : ""}`}
                  onClick={() => setCompactMode(!compactMode)}
                >
                  {compactMode ? "Detail" : "Compact"}
                </Button>
                <Button
                  variant="outline"
                  size="icon"
                  className="rounded-full bg-raised dark:bg-raised border-hairline-strong dark:border-hairline-strong hover:bg-fill dark:hover:bg-fill"
                  onClick={onClose}
                  aria-label="Close schema diagram"
                >
                  <X strokeWidth={1.5} className="w-3.5 h-3.5" />
                </Button>
              </div>
            </Panel>

            {/* Info panel with stats and search */}
            <Panel position="top-left" className="p-4">
              <div className="bg-raised/80 backdrop-blur-md border border-hairline-strong p-3 rounded-xl shadow-2xl space-y-2">
                <h3 className="text-xs font-medium text-fg mb-1 flex items-center gap-2">
                  <div className="w-2 h-2 rounded-full bg-brand-tint animate-pulse" />
                  ERD Visualizer
                </h3>
                <div className="flex items-center gap-3 text-xs text-fg-muted">
                  <span>{relationCountLabel(filteredSchema, capabilities)}</span>
                  <span>{graph.edgeCount} relationships</span>
                  {isLayouting && (
                    <span className="flex items-center gap-1 text-fg-subtle">
                      <LoaderCircle strokeWidth={1.5} className="w-3 h-3 animate-spin" />
                      layout
                    </span>
                  )}
                </div>

                {/* Search */}
                <div className="relative">
                  <Search
                    strokeWidth={1.5}
                    className="absolute left-2 top-1/2 -translate-y-1/2 w-3 h-3 text-fg-subtle"
                  />
                  <input
                    type="text"
                    placeholder="Filter tables..."
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    className="w-full pl-7 pr-2 py-1.5 bg-fill border border-hairline-strong rounded text-xs text-fg-secondary placeholder:text-fg-subtle focus:outline-none focus:border-brand-tint/50"
                  />
                </div>

                {/* No FK warning */}
                {showHeuristicWarning && (
                  <div className="flex items-start gap-1.5 text-[0.625rem] text-warning/80">
                    <Info strokeWidth={1.5} className="w-3 h-3 mt-0.5 shrink-0" />
                    <span>{heuristicWarningText}</span>
                  </div>
                )}

                {/* Selected node info */}
                {selectedTable && (
                  <div className="text-xs text-brand border-t border-hairline pt-2">
                    {/* The dotted ADDRESS and never the node id: the id is `diagramNodeId`, an
                        escaped address nobody reads, and never the bare label, which two
                        objects in two containers share (#789). */}
                    Selected: <span className="font-mono font-medium">{objectPathLabel(selectedTable.path)}</span>
                    <button onClick={() => selectTable(null)} className="ml-2 text-fg-subtle hover:text-fg-tertiary">
                      clear
                    </button>
                  </div>
                )}
              </div>
            </Panel>
          </ReactFlow>

          {/* Export overlay: covers the canvas while the live viewport
              transform is temporarily swapped for the fit-all capture. */}
          {exporting && (
            <div className="absolute inset-0 z-50 bg-canvas/85 flex flex-col items-center justify-center gap-2">
              <LoaderCircle strokeWidth={1.5} className="w-6 h-6 text-brand animate-spin" />
              <p className="text-fg-muted text-xs">Exporting {exporting.toUpperCase()}...</p>
            </div>
          )}
        </DiagramActionsContext.Provider>
      </HighlightStoreProvider>
    </motion.div>
  );
}

export function SchemaDiagram(props: SchemaDiagramProps) {
  return (
    <ReactFlowProvider>
      <SchemaDiagramInner {...props} />
    </ReactFlowProvider>
  );
}
