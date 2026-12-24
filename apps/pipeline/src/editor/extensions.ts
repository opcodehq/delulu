import { Image } from "@tiptap/extension-image";
import { TaskItem, TaskList } from "@tiptap/extension-list";
import { TableKit } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";

export const editorExtensions = (placeholder: string) => [
  StarterKit.configure({
    link: { openOnClick: true, defaultProtocol: "https" },
    // Markdown cannot represent underline.
    underline: false,
  }),
  Image,
  TaskList,
  TaskItem.configure({ nested: true }),
  TableKit,
  Placeholder.configure({ placeholder }),
  Markdown,
];
