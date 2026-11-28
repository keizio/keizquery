import {
  forwardRef,
  useEffect,
  useImperativeHandle,
  useRef,
} from "react";
import { EditorState, Compartment } from "@codemirror/state";
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
  placeholder as placeholderExt,
  rectangularSelection,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from "@codemirror/autocomplete";
import { HighlightStyle, bracketMatching, syntaxHighlighting } from "@codemirror/language";
import { MySQL, PostgreSQL, StandardSQL, sql } from "@codemirror/lang-sql";
import { tags } from "@lezer/highlight";
import type { Dialect } from "../../lib/ipc";

export interface SqlEditorHandle {
  focus: () => void;
  getSelection: () => string;
  getAll: () => string;
}

interface Props {
  value: string;
  dialect: Dialect;
  schema: Record<string, string[]>;
  onChange: (value: string) => void;
  onBlur?: (value: string) => void;
  onRun: (source: "all" | "selection") => void;
}

const keizHighlight = HighlightStyle.define([
  { tag: tags.keyword, color: "#e8a33d" },
  { tag: [tags.string, tags.special(tags.string)], color: "#a9c98d" },
  { tag: [tags.number, tags.bool, tags.null], color: "#7fc4c9" },
  { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "#6f7785", fontStyle: "italic" },
  { tag: [tags.typeName, tags.className], color: "#8fb3d9" },
  { tag: [tags.function(tags.variableName), tags.function(tags.propertyName)], color: "#d5c08a" },
  { tag: [tags.operator, tags.punctuation], color: "#9aa5b4" },
  { tag: tags.variableName, color: "#d7dce3" },
  { tag: tags.propertyName, color: "#d7dce3" },
  { tag: tags.invalid, color: "#e07a6a" },
]);

const editorTheme = EditorView.theme(
  {
    "&": {
      height: "100%",
      backgroundColor: "transparent",
      color: "var(--text)",
      fontSize: "13px",
    },
    "&.cm-focused": { outline: "none" },
    ".cm-scroller": {
      fontFamily: "var(--mono)",
      lineHeight: "1.55",
      overflow: "auto",
    },
    ".cm-content": { padding: "10px 0 40px", caretColor: "var(--accent)" },
    ".cm-line": { padding: "0 14px" },
    ".cm-gutters": {
      backgroundColor: "var(--bg-editor)",
      color: "var(--text-faint)",
      border: "none",
      borderRight: "1px solid var(--border)",
      minWidth: "42px",
    },
    ".cm-activeLineGutter": { backgroundColor: "#ffffff08", color: "var(--text-muted)" },
    ".cm-activeLine": { backgroundColor: "#ffffff06" },
    ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": {
      backgroundColor: "#e8a33d2e",
    },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--accent)" },
    ".cm-matchingBracket": {
      backgroundColor: "#e8a33d22",
      outline: "1px solid #e8a33d66",
    },
    ".cm-tooltip": {
      backgroundColor: "var(--bg-raised)",
      border: "1px solid var(--border-strong)",
      color: "var(--text)",
      borderRadius: "6px",
      boxShadow: "0 10px 30px #0008",
      fontFamily: "var(--mono)",
      fontSize: "12px",
    },
    ".cm-tooltip-autocomplete ul li[aria-selected]": {
      backgroundColor: "var(--accent-soft)",
      color: "var(--text)",
    },
    ".cm-tooltip-autocomplete ul li": { padding: "2px 6px" },
    ".cm-completionIcon": { opacity: "0.7" },
  },
  { dark: true },
);

function languageFor(dialect: Dialect, schema: Record<string, string[]>) {
  const config = { schema, upperCaseKeywords: false };
  switch (dialect) {
    case "mysql":
    case "mariadb":
      return sql({ ...config, dialect: MySQL });
    case "postgres":
      return sql({ ...config, dialect: PostgreSQL });
    default:
      return sql({ ...config, dialect: StandardSQL });
  }
}

export const SqlEditor = forwardRef<SqlEditorHandle, Props>(function SqlEditor(
  { value, dialect, schema, onChange, onBlur, onRun },
  ref,
) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const languageCompartment = useRef(new Compartment());
  const callbacks = useRef({ onChange, onBlur, onRun });
  callbacks.current = { onChange, onBlur, onRun };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        highlightActiveLineGutter(),
        highlightActiveLine(),
        history(),
        drawSelection(),
        dropCursor(),
        rectangularSelection(),
        crosshairCursor(),
        bracketMatching(),
        closeBrackets(),
        autocompletion({ activateOnTyping: true, maxRenderedOptions: 60 }),
        placeholderExt("SELECT * FROM …"),
        languageCompartment.current.of(languageFor(dialect, schema)),
        syntaxHighlighting(keizHighlight),
        editorTheme,
        EditorView.lineWrapping,
        EditorView.contentAttributes.of({
          "aria-label": "SQL editor",
          spellcheck: "false",
        }),
        keymap.of([
          {
            key: "Mod-Enter",
            run: () => {
              callbacks.current.onRun("all");
              return true;
            },
          },
          {
            key: "Shift-Mod-Enter",
            run: () => {
              callbacks.current.onRun("selection");
              return true;
            },
          },
          ...closeBracketsKeymap,
          ...defaultKeymap,
          ...historyKeymap,
          ...completionKeymap,
          indentWithTab,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged) {
            callbacks.current.onChange(update.state.doc.toString());
          }
        }),
        EditorView.domEventHandlers({
          blur: (_event, view) => {
            callbacks.current.onBlur?.(view.state.doc.toString());
            return false;
          },
        }),
      ],
    });
    const view = new EditorView({ state, parent: host });
    viewRef.current = view;
    return () => {
      view.destroy();
      viewRef.current = null;
    };
    // The editor is created once; dialect/schema/value are synced below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: languageCompartment.current.reconfigure(languageFor(dialect, schema)),
    });
  }, [dialect, schema]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    const current = view.state.doc.toString();
    if (current === value) return;
    view.dispatch({
      changes: { from: 0, to: current.length, insert: value },
      selection: { anchor: value.length },
    });
  }, [value]);

  useImperativeHandle(ref, () => ({
    focus: () => viewRef.current?.focus(),
    getSelection: () => {
      const view = viewRef.current;
      if (!view) return "";
      const { from, to } = view.state.selection.main;
      return view.state.sliceDoc(from, to);
    },
    getAll: () => viewRef.current?.state.doc.toString() ?? "",
  }));

  return <div className="sql-editor" ref={hostRef} />;
});
