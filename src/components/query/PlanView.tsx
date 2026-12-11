import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, ListTree } from "lucide-react";
import clsx from "clsx";
import { formatCount } from "../../lib/format";
import { maxCost, type ParsedPlan, type PlanNode } from "../../lib/explain";

export function PlanView({ plan }: { plan: ParsedPlan }) {
  const [showRaw, setShowRaw] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const peak = useMemo(() => Math.max(1, maxCost(plan.root)), [plan.root]);

  const toggle = (id: string) => {
    setCollapsed((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="plan-view">
      <div className="plan-toolbar">
        <span className="plan-title">
          <ListTree size={13} /> Execution plan
        </span>
        <span className="spacer" />
        <button
          type="button"
          className={clsx("btn btn-sm", showRaw && "btn-active")}
          onClick={() => setShowRaw((value) => !value)}
        >
          {showRaw ? "Tree" : "Raw JSON"}
        </button>
        <button
          type="button"
          className="btn btn-sm"
          onClick={() => setCollapsed(new Set())}
        >
          Expand all
        </button>
      </div>
      {showRaw ? (
        <pre className="plan-raw">{JSON.stringify(plan.raw, null, 2)}</pre>
      ) : (
        <div className="plan-tree" role="tree" aria-label="Execution plan tree">
          <PlanBranch
            node={plan.root}
            peak={peak}
            collapsed={collapsed}
            onToggle={toggle}
            depth={0}
          />
        </div>
      )}
    </div>
  );
}

function PlanBranch({
  node,
  peak,
  collapsed,
  onToggle,
  depth,
}: {
  node: PlanNode;
  peak: number;
  collapsed: Set<string>;
  onToggle: (id: string) => void;
  depth: number;
}) {
  const open = !collapsed.has(node.id);
  const width = node.cost && peak > 0 ? Math.max(2, (node.cost / peak) * 100) : 0;
  return (
    <div className="plan-branch" role="treeitem" aria-expanded={node.children.length > 0 ? open : undefined}>
      <div className="plan-node" style={{ paddingLeft: `${depth * 16}px` }}>
        {node.children.length > 0 ? (
          <button
            type="button"
            className="icon-button icon-button-xs"
            aria-label={open ? "Collapse node" : "Expand node"}
            onClick={() => onToggle(node.id)}
          >
            {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </button>
        ) : (
          <span className="plan-twist-placeholder" />
        )}
        <span className="plan-node-label">{node.label}</span>
        {node.rows !== undefined ? (
          <span className="plan-rows">{formatCount(node.rows, "rows")}</span>
        ) : null}
        {node.cost !== undefined ? (
          <span className="plan-cost">{node.cost.toLocaleString()} cost</span>
        ) : null}
        {width > 0 ? (
          <span className="plan-bar" aria-hidden="true">
            <span className="plan-bar-fill" style={{ width: `${width}%` }} />
          </span>
        ) : null}
      </div>
      {node.summary ? <div className="plan-summary" style={{ marginLeft: `${depth * 16 + 24}px` }}>{node.summary}</div> : null}
      {open
        ? node.children.map((child) => (
            <PlanBranch
              key={child.id}
              node={child}
              peak={peak}
              collapsed={collapsed}
              onToggle={onToggle}
              depth={depth + 1}
            />
          ))
        : null}
    </div>
  );
}
