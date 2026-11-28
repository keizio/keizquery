import { Plus, Trash, X } from "lucide-react";
import type { FilterOp, ResultColumn } from "../../lib/ipc";

export interface DraftFilter {
  id: string;
  column: string;
  op: FilterOp;
  value: string;
}

export const FILTER_OPS: { value: FilterOp; label: string; needsValue: boolean }[] = [
  { value: "eq", label: "=", needsValue: true },
  { value: "ne", label: "≠", needsValue: true },
  { value: "gt", label: ">", needsValue: true },
  { value: "gte", label: "≥", needsValue: true },
  { value: "lt", label: "<", needsValue: true },
  { value: "lte", label: "≤", needsValue: true },
  { value: "like", label: "contains", needsValue: true },
  { value: "isNull", label: "is NULL", needsValue: false },
  { value: "notNull", label: "is not NULL", needsValue: false },
];

interface Props {
  columns: ResultColumn[];
  filters: DraftFilter[];
  appliedCount: number;
  disabled: boolean;
  onChange: (filters: DraftFilter[]) => void;
  onApply: () => void;
  onClear: () => void;
  onClose: () => void;
}

export function FilterBuilder({
  columns,
  filters,
  appliedCount,
  disabled,
  onChange,
  onApply,
  onClear,
  onClose,
}: Props) {
  const update = (id: string, patch: Partial<DraftFilter>) => {
    onChange(filters.map((filter) => (filter.id === id ? { ...filter, ...patch } : filter)));
  };

  const add = () => {
    const first = columns[0]?.name ?? "";
    onChange([
      ...filters,
      {
        id: `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        column: first,
        op: "eq",
        value: "",
      },
    ]);
  };

  return (
    <div className="filter-builder" role="region" aria-label="Filter rows">
      <div className="filter-head">
        <span className="filter-title">Filters</span>
        <span className="filter-join">ALL of</span>
        {appliedCount > 0 ? <span className="count-pill">{appliedCount} applied</span> : null}
        <span className="spacer" />
        <button type="button" className="link-button" onClick={add} disabled={disabled}>
          <Plus size={12} /> Add filter
        </button>
        <button
          type="button"
          className="icon-button icon-button-xs"
          aria-label="Close filters"
          onClick={onClose}
        >
          <X size={12} />
        </button>
      </div>

      {filters.length === 0 ? (
        <p className="filter-empty">
          No conditions. Add one to narrow the page; multiple rows are combined with AND.
        </p>
      ) : (
        <div className="filter-rows">
          {filters.map((filter) => {
            const op = FILTER_OPS.find((item) => item.value === filter.op);
            return (
              <div key={filter.id} className="filter-row">
                <select
                  className="input input-sm filter-column"
                  value={filter.column}
                  onChange={(event) => update(filter.id, { column: event.target.value })}
                  aria-label="Filter column"
                >
                  {columns.map((column) => (
                    <option key={column.name} value={column.name}>
                      {column.name}
                    </option>
                  ))}
                </select>
                <select
                  className="input input-sm filter-op"
                  value={filter.op}
                  onChange={(event) =>
                    update(filter.id, { op: event.target.value as FilterOp })
                  }
                  aria-label="Filter operator"
                >
                  {FILTER_OPS.map((item) => (
                    <option key={item.value} value={item.value}>
                      {item.label}
                    </option>
                  ))}
                </select>
                <input
                  className="input input-sm filter-value mono"
                  value={filter.value}
                  onChange={(event) => update(filter.id, { value: event.target.value })}
                  placeholder={filter.op === "like" ? "%pattern%" : "value"}
                  disabled={!op?.needsValue}
                  aria-label="Filter value"
                />
                <button
                  type="button"
                  className="icon-button icon-button-xs"
                  aria-label="Remove filter"
                  onClick={() => onChange(filters.filter((item) => item.id !== filter.id))}
                >
                  <Trash size={12} />
                </button>
              </div>
            );
          })}
        </div>
      )}

      <div className="filter-actions">
        <button type="button" className="btn btn-sm btn-primary" onClick={onApply} disabled={disabled}>
          Apply filters
        </button>
        <button type="button" className="btn btn-sm" onClick={onClear} disabled={disabled}>
          Clear
        </button>
        <span className="filter-hint">Values are sent as tagged cells, never concatenated.</span>
      </div>
    </div>
  );
}
