import { useId, useState, useRef, useEffect } from "react";
import {
  simplify,
  convertVolume,
  convertWeight,
  largestWholeVolumeUnit,
  largestWholeWeightUnit,
  unitType,
  clampToZero,
  type Fraction,
  type Measurement,
  type MeasurementType,
  type MeasurementUnit,
  type VolumeUnit,
  type WeightUnit,
} from "@recipe-book/shared";
import type { ReadonlyDeep } from "type-fest";
import { AcceptOrCancelEditor } from "../accept_or_cancel_editor/AcceptOrCancelEditor.tsx";
import { FractionDisplay, OpMode, OP_ROWS } from "./FractionEditor.tsx";
import "./MeasurementEditor.css";

// ---------------------------------------------------------------------------
// Unit groups
// ---------------------------------------------------------------------------

const VOLUME_US = [
  "tsp",
  "tbsp",
  "fl_oz",
  "cup",
  "pint",
  "quart",
  "gallon",
] as const satisfies readonly VolumeUnit[];
const VOLUME_METRIC = ["ml", "l"] as const satisfies readonly VolumeUnit[];
const WEIGHT_US = ["oz", "lb"] as const satisfies readonly WeightUnit[];
const WEIGHT_METRIC = ["g", "kg"] as const satisfies readonly WeightUnit[];

const UNIT_LABELS = {
  tsp: "tsp",
  tbsp: "tbsp",
  fl_oz: "fl oz",
  cup: "cup",
  pint: "pint",
  quart: "quart",
  gallon: "gallon",
  ml: "ml",
  l: "L",
  oz: "oz",
  lb: "lb",
  g: "g",
  kg: "kg",
  whole: "whole",
  pinch: "pinch",
  dash: "dash",
} as const satisfies Record<MeasurementUnit, string>;

const DEFAULT_UNIT = {
  volume: "cup",
  weight: "oz",
  count: "whole",
} as const satisfies Record<MeasurementType, MeasurementUnit>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function inferType(unit: MeasurementUnit): MeasurementType {
  return unitType(unit) ?? "volume";
}

/** Convert between units of the same type and system; returns value unchanged on failure. */
function tryConvert(value: Fraction, from: MeasurementUnit, to: MeasurementUnit): Fraction {
  if (from === to) return value;
  try {
    const t = inferType(from);
    if (t !== inferType(to)) return value;
    if (t === "volume") return convertVolume(value, from as VolumeUnit, to as VolumeUnit);
    if (t === "weight") return convertWeight(value, from as WeightUnit, to as WeightUnit);
    return value;
  } catch {
    return value; // cross-system (e.g. tsp → ml)
  }
}

/** Convert to the largest unit that makes the value a whole number. */
function bestUnitConversion(value: Fraction, unit: MeasurementUnit): Measurement {
  const t = inferType(unit);
  if (t === "volume") {
    const best = largestWholeVolumeUnit(value, unit as VolumeUnit);
    return { value: convertVolume(value, unit as VolumeUnit, best), unit: best };
  }
  if (t === "weight") {
    const best = largestWholeWeightUnit(value, unit as WeightUnit);
    return { value: convertWeight(value, unit as WeightUnit, best), unit: best };
  }
  return { value, unit };
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export type MeasurementEditorProps = ReadonlyDeep<{
  value: Measurement;
  onCommit: (value: Measurement) => void;
  onCancel?: () => void;
  initiallyOpen?: boolean;
}>;

export function MeasurementEditor({
  value,
  onCommit,
  onCancel,
  initiallyOpen = false,
}: MeasurementEditorProps) {
  const uid = useId();
  const [editing, setEditing] = useState(initiallyOpen);
  const [original, setOriginal] = useState<Fraction>(value.value);
  const [current, setCurrent] = useState<Fraction>(value.value);
  const [opMode, setOpMode] = useState<OpMode>("=");
  const [mtype, setMtype] = useState<MeasurementType>(() => inferType(value.unit));
  const [unit, setUnit] = useState<MeasurementUnit>(value.unit);
  const rootRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (editing && rootRef.current) {
      rootRef.current.focus();
    }
  }, [editing]);

  function openEditor() {
    setOriginal(value.value);
    setCurrent(value.value);
    setOpMode("÷");
    setMtype(inferType(value.unit));
    setUnit(value.unit);
    setEditing(true);
  }

  function revertAndClose() {
    setCurrent(original);
    setEditing(false);
    onCancel?.();
  }

  function applyOpButton(label: string) {
    const op = OP_ROWS[opMode].find((o) => o.label === label);
    if (op) setCurrent(clampToZero(simplify(op.apply(current))));
  }

  function handleTypeChange(newType: MeasurementType) {
    setMtype(newType);
    setUnit(DEFAULT_UNIT[newType]);
  }

  function handleUnitChange(newUnit: MeasurementUnit) {
    const converted = tryConvert(current, unit, newUnit);
    setCurrent(converted);
    setUnit(newUnit);
  }

  function commit() {
    const result = bestUnitConversion(current, unit);
    onCommit({ value: simplify(result.value), unit: result.unit });
    setEditing(false);
  }

  if (!editing) {
    return (
      <span className="measurement-editor-root measurement-editor-root--closed">
        <FractionDisplay value={value.value} />
        <span className="measurement-editor-unit">{UNIT_LABELS[value.unit]}</span>
        <button
          type="button"
          className="fraction-editor-toggle-btn"
          onClick={openEditor}
          aria-label="Edit measurement"
        >
          ±
        </button>
      </span>
    );
  }

  return (
    <AcceptOrCancelEditor
      cancelLabel="Cancel changes"
      acceptLabel="Accept changes"
      onCancel={revertAndClose}
      onAccept={commit}
    >
      <span
        ref={rootRef}
        tabIndex={-1}
        className="measurement-editor-root measurement-editor-root--open"
      >
        <span className="fraction-editor-header">
          <FractionDisplay value={current} />
          <span className="measurement-editor-unit">{UNIT_LABELS[unit]}</span>
        </span>

        <span className="fraction-editor-op-modes" role="group" aria-label="Operation type">
          {OpMode.values.map((mode) => (
            <label key={mode} className="fraction-editor-mode-label">
              <input
                type="radio"
                className="fraction-editor-mode-radio"
                name="measurement-editor-op-mode"
                value={mode}
                checked={opMode === mode}
                onChange={() => setOpMode(mode)}
                id={`${uid}-mode-${OpMode.values.indexOf(mode)}`}
                aria-label={mode}
              />
              <span className="fraction-editor-mode-symbol" aria-hidden>
                {mode}
              </span>
            </label>
          ))}
        </span>

        <span className="fraction-editor-op-buttons">
          {OP_ROWS[opMode].map((op) => (
            <button
              key={op.label}
              type="button"
              className="fraction-editor-op-btn"
              onClick={() => applyOpButton(op.label)}
            >
              {op.label}
            </button>
          ))}
        </span>

        {/* Type + unit selectors inserted between op buttons and OK */}
        <span className="measurement-editor-controls">
          <label className="measurement-editor-control-label">
            Type
            <select
              className="measurement-editor-select"
              value={mtype}
              onChange={(e) => handleTypeChange(e.target.value as MeasurementType)}
              id={`${uid}-type`}
              aria-label="Measurement type"
            >
              <option value="volume">Volume</option>
              <option value="weight">Weight</option>
              <option value="count">Count</option>
            </select>
          </label>

          <label className="measurement-editor-control-label">
            Unit
            <select
              className="measurement-editor-select"
              value={unit}
              onChange={(e) => handleUnitChange(e.target.value as MeasurementUnit)}
              id={`${uid}-unit`}
              aria-label="Measurement unit"
            >
              {mtype === "volume" && (
                <>
                  <optgroup label="US">
                    {VOLUME_US.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Metric">
                    {VOLUME_METRIC.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
              {mtype === "weight" && (
                <>
                  <optgroup label="US">
                    {WEIGHT_US.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </optgroup>
                  <optgroup label="Metric">
                    {WEIGHT_METRIC.map((u) => (
                      <option key={u} value={u}>
                        {UNIT_LABELS[u]}
                      </option>
                    ))}
                  </optgroup>
                </>
              )}
              {mtype === "count" && (
                <>
                  <option value="whole">{UNIT_LABELS.whole}</option>
                  <option value="pinch">{UNIT_LABELS.pinch}</option>
                  <option value="dash">{UNIT_LABELS.dash}</option>
                </>
              )}
            </select>
          </label>
        </span>

        <span className="measurement-editor-bottom-row">
          <button
            type="button"
            className="fraction-editor-toggle-btn"
            onClick={revertAndClose}
            aria-label="Cancel changes"
          >
            ↩
          </button>
          <button
            type="button"
            className="fraction-editor-ok-btn"
            onClick={commit}
            aria-label="Accept changes"
          >
            ✔︎
          </button>
        </span>
      </span>
    </AcceptOrCancelEditor>
  );
}
