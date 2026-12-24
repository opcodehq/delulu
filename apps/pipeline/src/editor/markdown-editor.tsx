import { cn } from "@delulu/design-system/lib/utils";
import { Icon } from "@delulu/design-system/providers/icon";
import {
  SourceCodeIcon,
  TextBoldIcon,
  TextItalicIcon,
  TextStrikethroughIcon,
} from "@delulu/icons";
import { EditorContent, useEditor, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import { useEffect, useRef } from "react";
import { editorExtensions } from "./extensions.ts";
import { readMarkdown } from "./markdown.ts";
import { SlashCommands } from "./slash-menu.tsx";

const formats = [
  { mark: "bold", label: "Bold", icon: TextBoldIcon },
  { mark: "italic", label: "Italic", icon: TextItalicIcon },
  { mark: "strike", label: "Strikethrough", icon: TextStrikethroughIcon },
  { mark: "code", label: "Code", icon: SourceCodeIcon },
] as const;

export default function MarkdownEditor({
  label,
  value,
  onChange,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (markdown: string) => void;
  placeholder: string;
}) {
  // What the editor holds, as Markdown. Anything else came from outside.
  const current = useRef(value);
  const change = useRef(onChange);
  change.current = onChange;

  const editor = useEditor({
    extensions: [...editorExtensions(placeholder), SlashCommands],
    content: value,
    contentType: "markdown",
    editorProps: {
      attributes: {
        "aria-label": label,
        "aria-multiline": "true",
        class: "writing min-h-[45vh]",
        role: "textbox",
      },
    },
    onUpdate: ({ editor: updated }) => {
      current.current = readMarkdown(updated);
      change.current(current.current);
    },
  });

  useEffect(() => {
    if (editor && value !== current.current) {
      current.current = value;
      editor.commands.setContent(value, {
        contentType: "markdown",
        emitUpdate: false,
      });
    }
  }, [editor, value]);

  const active = useEditorState({
    editor,
    selector: ({ editor: state }) =>
      formats.map(({ mark }) => state?.isActive(mark) ?? false),
  });

  return (
    <>
      {editor && (
        <BubbleMenu
          className="flex gap-0.5 rounded-lg bg-popover p-0.5 shadow-float"
          editor={editor}
        >
          {formats.map(({ mark, label: name, icon }, index) => (
            <button
              aria-label={name}
              aria-pressed={active?.[index]}
              className={cn(
                "flex size-8 items-center justify-center rounded-sm hover:bg-accent",
                active?.[index] && "bg-accent"
              )}
              key={mark}
              onClick={() => editor.chain().focus().toggleMark(mark).run()}
              onMouseDown={(event) => event.preventDefault()}
              type="button"
            >
              <Icon icon={icon} size={16} />
            </button>
          ))}
        </BubbleMenu>
      )}
      <EditorContent editor={editor} />
    </>
  );
}
